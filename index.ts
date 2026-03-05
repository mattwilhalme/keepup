// supabase/functions/ingest-rss/index.ts
// Deploy: supabase functions deploy ingest-rss
// Cron: select cron.schedule('ingest-rss', '*/30 * * * *', 'select net.http_post(...)');

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

// ── Clustering: extract meaningful tokens from headline + URL slug ──────────
function extractTokens(text: string): Set<string> {
  const STOPWORDS = new Set([
    "a","an","the","and","or","but","in","on","at","to","for","of","with",
    "is","are","was","were","be","been","being","have","has","had","do","does",
    "did","will","would","could","should","may","might","shall","can","need",
    "from","by","as","up","about","into","through","during","after","before",
    "this","that","these","those","it","its","he","she","they","we","you","i",
    "says","said","new","over","also","just","more","than","its","their","our",
  ]);
  return new Set(
    text.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/[\s-]+/)
      .filter(t => t.length > 2 && !STOPWORDS.has(t))
  );
}

function urlSlugTokens(url: string): Set<string> {
  try {
    const path = new URL(url).pathname;
    // strip dates like /2024/03/04/ and section prefixes
    const cleaned = path.replace(/\/\d{4}\/\d{2}\/\d{2}\//g, "/")
                        .replace(/\.(html|htm|php|aspx)$/i, "");
    return extractTokens(cleaned.replace(/\//g, " "));
  } catch {
    return new Set();
  }
}

function clusterScore(
  headline: string,
  url: string,
  storyTitle: string,
  storyTag: string
): number {
  const itemTokens = new Set([
    ...extractTokens(headline),
    ...urlSlugTokens(url),
  ]);
  const storyTokens = new Set([
    ...extractTokens(storyTitle),
    ...extractTokens(storyTag ?? ""),
  ]);

  let matches = 0;
  for (const token of itemTokens) {
    if (storyTokens.has(token)) matches++;
  }

  const union = new Set([...itemTokens, ...storyTokens]);
  return union.size > 0 ? matches / union.size : 0;
}

// ── Parse RSS/Atom XML ───────────────────────────────────────────────────────
function parseRSS(xml: string): Array<{ title: string; link: string; pubDate: string }> {
  const items: Array<{ title: string; link: string; pubDate: string }> = [];

  // Handle both RSS <item> and Atom <entry>
  const itemRegex = /<(?:item|entry)[\s>]([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;

  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];

    const title = (
      block.match(/<title[^>]*><!\[CDATA\[(.*?)\]\]><\/title>/s) ||
      block.match(/<title[^>]*>(.*?)<\/title>/s)
    )?.[1]?.trim() ?? "";

    const link = (
      block.match(/<link[^>]*href=["'](.*?)["']/i) ||
      block.match(/<link[^>]*>(.*?)<\/link>/s)
    )?.[1]?.trim() ?? "";

    const pubDate = (
      block.match(/<pubDate[^>]*>(.*?)<\/pubDate>/s) ||
      block.match(/<published[^>]*>(.*?)<\/published>/s) ||
      block.match(/<updated[^>]*>(.*?)<\/updated>/s)
    )?.[1]?.trim() ?? "";

    if (title && link) {
      items.push({ title, link, pubDate });
    }
  }

  return items.slice(0, 20); // max 20 per source per run
}

// ── Main handler ─────────────────────────────────────────────────────────────
Deno.serve(async () => {
  try {
    // 1. Fetch all active sources
    const { data: sources, error: sourcesError } = await supabase
      .from("feed_sources")
      .select("*")
      .eq("active", true);

    if (sourcesError) throw sourcesError;

    // 2. Fetch active stories for clustering
    const { data: stories } = await supabase
      .from("stories")
      .select("id, title, tag")
      .eq("status", "active");

    // 3. Get existing URLs to avoid duplicates
    const { data: existingItems } = await supabase
      .from("inbox_items")
      .select("source_url")
      .gte("created_at", new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());

    const existingUrls = new Set((existingItems ?? []).map((i: any) => i.source_url));

    let totalInserted = 0;
    const errors: string[] = [];

    // 4. Process each source
    for (const source of sources ?? []) {
      try {
        const res = await fetch(source.rss_url, {
          headers: { "User-Agent": "KeepUp/1.0 RSS Reader" },
          signal: AbortSignal.timeout(8000),
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const xml = await res.text();
        const items = parseRSS(xml);

        const toInsert = [];

        for (const item of items) {
          if (!item.link || existingUrls.has(item.link)) continue;

          // Find best story match
          let bestStoryId = null;
          let bestScore = 0;

          for (const story of stories ?? []) {
            const score = clusterScore(item.title, item.link, story.title, story.tag);
            if (score > bestScore) {
              bestScore = score;
              bestStoryId = story.id;
            }
          }

          toInsert.push({
            headline: item.title.replace(/<[^>]+>/g, ""), // strip any HTML
            source_name: source.name,
            source_url: item.link,
            published_at: item.pubDate ? new Date(item.pubDate).toISOString() : null,
            suggested_story_id: bestScore > 0.15 ? bestStoryId : null,
            suggestion_confidence: bestScore,
            is_reddit: source.type === "reddit",
            raw_feed_data: { source_id: source.id, raw_title: item.title },
          });

          existingUrls.add(item.link);
        }

        if (toInsert.length > 0) {
          const { error: insertError } = await supabase
            .from("inbox_items")
            .upsert(toInsert, { onConflict: "source_url", ignoreDuplicates: true });

          if (insertError) throw insertError;
          totalInserted += toInsert.length;
        }

        // Update last_fetched_at
        await supabase
          .from("feed_sources")
          .update({ last_fetched_at: new Date().toISOString(), fetch_error: null })
          .eq("id", source.id);

      } catch (err: any) {
        errors.push(`${source.name}: ${err.message}`);
        await supabase
          .from("feed_sources")
          .update({ fetch_error: err.message })
          .eq("id", source.id);
      }
    }

    return new Response(JSON.stringify({
      success: true,
      inserted: totalInserted,
      sources_processed: sources?.length ?? 0,
      errors,
    }), { headers: { "Content-Type": "application/json" } });

  } catch (err: any) {
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});

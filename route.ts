// src/app/api/capture/route.ts
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

function extractTokens(text: string): Set<string> {
  const STOPWORDS = new Set([
    "a","an","the","and","or","but","in","on","at","to","for","of","with",
    "is","are","was","were","be","been","have","has","had","will","would",
    "could","should","from","by","as","about","this","that","says","said",
    "new","over","also","just","more","than","its","their","our","after",
  ]);
  return new Set(
    text.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/[\s-]+/)
      .filter(t => t.length > 2 && !STOPWORDS.has(t))
  );
}

function clusterScore(headline: string, url: string, storyTitle: string, storyTag: string): number {
  const urlPath = (() => {
    try { return new URL(url).pathname.replace(/\/\d{4}\/\d{2}\/\d{2}\//g, "/"); }
    catch { return ""; }
  })();

  const itemTokens = new Set([...extractTokens(headline), ...extractTokens(urlPath)]);
  const storyTokens = new Set([...extractTokens(storyTitle), ...extractTokens(storyTag ?? "")]);

  let matches = 0;
  for (const token of itemTokens) {
    if (storyTokens.has(token)) matches++;
  }
  const union = new Set([...itemTokens, ...storyTokens]);
  return union.size > 0 ? matches / union.size : 0;
}

async function fetchHeadline(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "KeepUp/1.0" },
      signal: AbortSignal.timeout(5000),
    });
    const html = await res.text();
    // Try og:title first, fall back to <title>
    const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
    const titleTag = html.match(/<title[^>]*>(.*?)<\/title>/is)?.[1]?.replace(/<[^>]+>/g, "");
    return (ogTitle || titleTag || "").trim().slice(0, 300);
  } catch {
    return "";
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { url, title } = body;

    if (!url) {
      return NextResponse.json({ error: "url is required" }, { status: 400 });
    }

    // Authenticate via capture token in Authorization header
    const authHeader = req.headers.get("authorization");
    const token = authHeader?.replace("Bearer ", "").trim();

    if (!token) {
      return NextResponse.json({ error: "Missing authorization token" }, { status: 401 });
    }

    const { data: user } = await supabase
      .from("users")
      .select("id")
      .eq("capture_token", token)
      .single();

    if (!user) {
      return NextResponse.json({ error: "Invalid token" }, { status: 401 });
    }

    // Fetch headline if not provided
    const headline = title || await fetchHeadline(url);

    // Find best matching story
    const { data: stories } = await supabase
      .from("stories")
      .select("id, title, tag, slug")
      .eq("status", "active")
      .eq("is_public", true);

    let matchedStoryId = null;
    let matchedStory = null;
    let bestScore = 0;

    for (const story of stories ?? []) {
      const score = clusterScore(headline, url, story.title, story.tag);
      if (score > bestScore) {
        bestScore = score;
        matchedStoryId = story.id;
        matchedStory = story;
      }
    }

    const MATCH_THRESHOLD = 0.15;
    const matched = bestScore >= MATCH_THRESHOLD;

    // Save to captured_urls
    await supabase.from("captured_urls").insert({
      user_id: user.id,
      url,
      headline: headline || null,
      matched_story_id: matched ? matchedStoryId : null,
      match_confidence: bestScore,
      status: matched ? "matched" : "pending",
    });

    // If matched, also auto-follow that story
    if (matched && matchedStoryId) {
      await supabase.from("follows").upsert(
        { user_id: user.id, story_id: matchedStoryId },
        { onConflict: "user_id,story_id", ignoreDuplicates: true }
      );
    }

    // Also drop into inbox for editor awareness
    await supabase.from("inbox_items").upsert({
      headline: headline || url,
      source_name: "User Capture",
      source_url: url,
      suggested_story_id: matched ? matchedStoryId : null,
      suggestion_confidence: bestScore,
      is_reddit: false,
    }, { onConflict: "source_url", ignoreDuplicates: true });

    return NextResponse.json({
      success: true,
      status: matched ? "matched" : "queued",
      thread_title: matched ? matchedStory?.title : null,
      thread_slug: matched ? matchedStory?.slug : null,
      message: matched
        ? `Added to "${matchedStory?.title}"`
        : "Saved — we'll match this to a story thread",
    });

  } catch (err: any) {
    console.error("Capture error:", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

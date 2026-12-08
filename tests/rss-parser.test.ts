import { describe, it, expect } from "vitest";
import { parseYouTubeRssXml } from "@/server/services/rss.service";

describe("YouTube RSS Parser", () => {
  it("extracts up to 15 videos with trimmed descriptions", () => {
    const entries = Array.from({ length: 18 }, (_, i) => {
      const id = `vid_${i + 1}`;
      const longDesc = "x".repeat(500);
      return `
        <entry>
          <id>yt:video:${id}</id>
          <yt:videoId>${id}</yt:videoId>
          <title>Video Title ${i + 1}</title>
          <published>2026-12-01T10:00:00+00:00</published>
          <media:group>
            <media:description>${longDesc}</media:description>
          </media:group>
        </entry>`;
    }).join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?><feed>${entries}</feed>`;
    const videos = parseYouTubeRssXml(xml);

    expect(videos).toHaveLength(15);
    expect(videos[0]).toMatchObject({
      videoId: "vid_1",
      title: "Video Title 1",
      thumbnailUrl: "https://i.ytimg.com/vi/vid_1/mqdefault.jpg",
      url: "https://www.youtube.com/watch?v=vid_1",
    });
    expect(videos[0].description?.length).toBe(400);
  });

  it("returns empty array when feed has no entries", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><feed><title>Empty</title></feed>`;
    expect(parseYouTubeRssXml(xml)).toEqual([]);
  });
});

import { defineConfig } from "vitepress";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  lang: "en-US",
  base: process.env.GITHUB_ACTIONS === "true" ? "/rawkoon/" : "/",
  title: "Rawkoon",
  description:
    "Self-hosted movie, TV, and book library documentation",
  sitemap: { hostname: "https://samlo.cloud/rawkoon/" },
  cleanUrls: true,
  // Dev instructions name local URLs (contributing.md sends you to
  // http://localhost:5173); VitePress 2 linkifies them inside <code> and then
  // fails the build on a "dead" page that was never a page.
  ignoreDeadLinks: [/^https?:\/\/localhost(:\d+)?(\/|$)/],
  // docs/superpowers holds internal plans and specs. Nothing links to them, and
  // VitePress runs every page through the Vue compiler — a plain-prose `<id>`
  // placeholder in a plan reads as an unclosed HTML tag and fails the whole
  // build, which only shows up when a release tries to publish the docs.
  srcExclude: ["superpowers/**"],
  appearance: false,
  vite: {
    publicDir: fileURLToPath(new URL("../../apps/web/public", import.meta.url)),
  },
  themeConfig: {
    logo: { src: "/icon.svg", alt: "Rawkoon" },
    nav: [
      { text: "Use Rawkoon", link: "/getting-started" },
      { text: "Self-host Rawkoon", link: "/self-hosting" },
      { text: "Development", link: "/architecture" },
    ],
    sidebar: [
      {
        text: "Use Rawkoon",
        items: [
          { text: "Getting started", link: "/getting-started" },
          { text: "Requests", link: "/library/requests" },
          { text: "TV app", link: "/tv-app" },
          { text: "MCP server (AI clients)", link: "/mcp" },
          { text: "Quality profiles", link: "/library/quality-profiles" },
          { text: "AI release picks", link: "/library/ai-release-picks" },
          { text: "Media metadata", link: "/library/metadata" },
          { text: "Shelves", link: "/library/shelves" },
          { text: "Books and audiobooks", link: "/library/books" },
          { text: "Downloads and files", link: "/library/downloads-and-files" },
          { text: "Requests", link: "/library/requests" },
          { text: "Privacy policy", link: "/privacy" },
        ],
      },
      {
        text: "Self-host Rawkoon",
        items: [
          { text: "Self-hosting", link: "/self-hosting" },
          { text: "Integrations", link: "/integrations" },
          { text: "Deployment and recovery", link: "/deployment" },
        ],
      },
      {
        text: "Development",
        items: [
          { text: "Architecture", link: "/architecture" },
          { text: "Decisions", link: "/decisions" },
          { text: "Contributing", link: "/development/contributing" },
          { text: "Web API client", link: "/development/api-client" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/samuelloranger/rawkoon" }],
    outline: [2, 3],
  },
});

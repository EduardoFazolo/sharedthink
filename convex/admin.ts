// Admin functions. Run from the CLI only (`npx convex run [--prod] admin:...`), never exposed over HTTP.
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { SLUG, SLUG_RULE } from "./core";

// Rename a project. Members, facts and notes point at its id, so they follow. Linked repos must re-run init.
export const renameProject = internalMutation({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, { from, to }) => {
    if (!SLUG.test(to)) throw new Error(SLUG_RULE);
    const p = await ctx.db.query("projects").withIndex("by_slug", (q) => q.eq("slug", from)).unique();
    if (!p) throw new Error(`no project '${from}'`);
    if (await ctx.db.query("projects").withIndex("by_slug", (q) => q.eq("slug", to)).unique()) throw new Error(`'${to}' already exists`);
    await ctx.db.patch(p._id, { slug: to });
    return { from, to };
  },
});

// Testing: a throwaway account (by token hash) added to a project, to see what another member sees.
export const testMember = internalMutation({
  args: { email: v.string(), tokenHash: v.string(), project: v.string() },
  handler: async (ctx, { email, tokenHash, project }) => {
    const p = await ctx.db.query("projects").withIndex("by_slug", (q) => q.eq("slug", project)).unique();
    if (!p) throw new Error(`no project '${project}'`);
    let u = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (!u) u = (await ctx.db.get(await ctx.db.insert("users", { name: email, email, createdAt: Date.now() })))!;
    await ctx.db.insert("tokens", { userId: u._id, tokenHash, createdAt: Date.now() });
    const m = await ctx.db.query("members").withIndex("by_project_user", (q) => q.eq("projectId", p._id).eq("userId", u!._id)).unique();
    if (!m) await ctx.db.insert("members", { projectId: p._id, userId: u._id, role: "member" });
    return { email, project };
  },
});

// Set a project's rules, or one board's description, without being its owner (e.g. after a format change).
export const setProjectText = internalMutation({
  args: { project: v.string(), rules: v.optional(v.string()), board: v.optional(v.string()), about: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.query("projects").withIndex("by_slug", (q) => q.eq("slug", a.project)).unique();
    if (!p) throw new Error(`no project '${a.project}'`);
    if (a.rules) await ctx.db.patch(p._id, { rules: a.rules.trim() });
    if (a.board && a.about) {
      const b = await ctx.db.query("boards").withIndex("by_project_name", (q) => q.eq("projectId", p._id).eq("name", a.board!)).unique();
      if (!b) throw new Error(`no board '${a.board}'`);
      await ctx.db.patch(b._id, { about: a.about.trim() });
    }
    return { project: a.project };
  },
});

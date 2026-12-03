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

// Offboard a user from the server: disable their account, revoke all tokens & in-flight logins, and remove memberships/machines/readers/invites.
// If they own any project, pass transferTo (another existing user's email) so projects are never orphaned.
export const revokeUser = internalMutation({
  args: { email: v.string(), transferTo: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const email = a.email.trim().toLowerCase();
    const u = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    let tokens = 0;
    let memberships = 0;
    let logins = 0;
    let transferred = 0;
    if (u) {
      const mems = await ctx.db.query("members").withIndex("by_user", (q) => q.eq("userId", u._id)).collect();
      const owned = mems.filter((m) => m.role === "owner");
      let nextOwner: typeof u | null = null;
      if (owned.length) {
        if (!a.transferTo) {
          const slugs = (await Promise.all(owned.map((m) => ctx.db.get(m.projectId)))).flatMap((p) => (p ? [p.slug] : []));
          throw new Error(`${email} owns project(s): ${slugs.join(", ")}. Pass transferTo: "<other user's email>" to transfer ownership first.`);
        }
        const toEmail = a.transferTo.trim().toLowerCase();
        nextOwner = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", toEmail)).unique();
        if (!nextOwner || nextOwner._id === u._id || nextOwner.disabled)
          throw new Error(`transferTo '${toEmail}' must be another active user`);
      }
      await ctx.db.patch(u._id, { disabled: true });
      for (const t of await ctx.db.query("tokens").withIndex("by_user", (q) => q.eq("userId", u._id)).collect()) {
        await ctx.db.delete(t._id);
        tokens++;
      }
      for (const l of await ctx.db.query("logins").collect()) {
        if (l.userId === u._id || l.email === email) {
          await ctx.db.delete(l._id);
          logins++;
        }
      }
      for (const m of mems) {
        if (m.role === "owner" && nextOwner) {
          const existingNext = await ctx.db
            .query("members")
            .withIndex("by_project_user", (q) => q.eq("projectId", m.projectId).eq("userId", nextOwner!._id))
            .unique();
          if (existingNext) await ctx.db.patch(existingNext._id, { role: "owner" });
          else await ctx.db.insert("members", { projectId: m.projectId, userId: nextOwner._id, role: "owner" });
          transferred++;
        }
        for (const s of await ctx.db.query("sources").withIndex("by_project_name", (q) => q.eq("projectId", m.projectId)).collect())
          if (s.readers.includes(u._id) || s.hidden?.includes(u._id))
            await ctx.db.patch(s._id, { readers: s.readers.filter((r) => r !== u._id), hidden: (s.hidden ?? []).filter((r) => r !== u._id) });
        for (const mc of await ctx.db.query("machines").withIndex("by_project_key", (q) => q.eq("projectId", m.projectId)).collect())
          if (mc.userId === u._id) await ctx.db.delete(mc._id);
        await ctx.db.delete(m._id);
        memberships++;
      }
      for (const om of await ctx.db.query("orgMembers").withIndex("by_user", (q) => q.eq("userId", u._id)).collect()) {
        if (om.role === "owner" && nextOwner) {
          const existingNext = await ctx.db
            .query("orgMembers")
            .withIndex("by_org_user", (q) => q.eq("orgId", om.orgId).eq("userId", nextOwner!._id))
            .unique();
          if (existingNext) await ctx.db.patch(existingNext._id, { role: "owner" });
          else await ctx.db.insert("orgMembers", { orgId: om.orgId, userId: nextOwner._id, role: "owner" });
        }
        await ctx.db.delete(om._id);
      }
    }
    let invites = 0;
    for (const inv of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) {
      await ctx.db.delete(inv._id);
      invites++;
    }
    return { email, found: !!u, tokens, logins, memberships, transferred, invites };
  },
});

// Set a user's handle or attach an existing org/project namespace (for bootstrapping existing deployments).
export const setupNamespace = internalMutation({
  args: {
    email: v.string(),
    handle: v.optional(v.string()),
    org: v.optional(v.string()),
    attachProjects: v.optional(v.array(v.string())),
  },
  handler: async (ctx, a) => {
    const email = a.email.trim().toLowerCase();
    const u = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (!u) throw new Error(`no user '${email}'`);
    if (a.handle) {
      const h = a.handle.trim().toLowerCase();
      const takenUser = await ctx.db.query("users").withIndex("by_handle", (q) => q.eq("handle", h)).unique();
      const takenOrg = await ctx.db.query("orgs").withIndex("by_slug", (q) => q.eq("slug", h)).unique();
      if ((takenUser && takenUser._id !== u._id) || takenOrg) throw new Error(`namespace '${h}' already taken`);
      await ctx.db.patch(u._id, { handle: h });
    }
    let orgId;
    if (a.org) {
      const s = a.org.trim().toLowerCase();
      let org = await ctx.db.query("orgs").withIndex("by_slug", (q) => q.eq("slug", s)).unique();
      if (!org) {
        const id = await ctx.db.insert("orgs", { slug: s, createdBy: u._id, createdAt: Date.now() });
        org = (await ctx.db.get(id))!;
      }
      orgId = org._id;
      const om = await ctx.db.query("orgMembers").withIndex("by_org_user", (q) => q.eq("orgId", org._id).eq("userId", u._id)).unique();
      if (!om) await ctx.db.insert("orgMembers", { orgId: org._id, userId: u._id, role: "owner" });
      else if (om.role !== "owner") await ctx.db.patch(om._id, { role: "owner" });
      for (const slug of a.attachProjects ?? []) {
        const p = await ctx.db.query("projects").withIndex("by_slug", (q) => q.eq("slug", slug)).unique();
        if (p) await ctx.db.patch(p._id, { orgId: org._id });
      }
    }
    return { email, handle: a.handle ?? u.handle, org: a.org, orgId };
  },
});

// 0.15.1 made keys that acted as the person who made them. Each becomes what a key is now: an agent of its own name, a
// member of that one project. The key itself keeps working. A name already taken in the project gets its maker's added.
export const keysToAgents = internalMutation({
  args: {},
  handler: async (ctx) => {
    const done: string[] = [];
    for (const t of await ctx.db.query("tokens").collect()) {
      if (!t.key) continue;
      const mems = await ctx.db.query("members").withIndex("by_project_user", (q) => q.eq("projectId", t.key!.projectId)).collect();
      const names = new Set((await Promise.all(mems.map((m) => ctx.db.get(m.userId)))).map((u) => u?.name.toLowerCase()));
      let name = t.key.name;
      for (let i = 2; names.has(name); i++) name = `${t.key.name}-${i}`;
      const id = await ctx.db.insert("users", { name, agent: { projectId: t.key.projectId, by: t.userId }, createdAt: t.createdAt });
      await ctx.db.insert("members", { projectId: t.key.projectId, userId: id, role: "member" });
      const row = await ctx.db.query("machines").withIndex("by_project_key", (q) => q.eq("projectId", t.key!.projectId).eq("key", String(t._id))).unique();
      if (row) await ctx.db.patch(row._id, { userId: id, name: undefined });
      await ctx.db.patch(t._id, { userId: id, key: undefined });
      done.push(name);
    }
    return done;
  },
});

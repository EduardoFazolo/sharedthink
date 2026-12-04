import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // A person. Identity = their Google email.
  users: defineTable({
    name: v.string(),
    email: v.optional(v.string()),
    handle: v.optional(v.string()), // personal namespace (like a GitHub username): owns <handle>/*
    googleSub: v.optional(v.string()), // the Google account behind this user, set at first login (an email can change hands)
    disabled: v.optional(v.boolean()), // set by admin:revokeUser so the user cannot log back in
    // An agent with a key instead of a login: a member of this one project, made by one of its owners or maintainers.
    agent: v.optional(v.object({ projectId: v.id("projects"), by: v.id("users") })),
    mine: v.optional(v.string()), // this person's own rules for their agents, in every project (my_rules everywhere)
    createdAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_email", ["email"])
    .index("by_handle", ["handle"]),

  // An organization: owns the <slug>/* project namespace. Shares the same namespace as user handles.
  orgs: defineTable({
    slug: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_slug", ["slug"]),

  orgMembers: defineTable({
    orgId: v.id("orgs"),
    userId: v.id("users"),
    role: v.union(v.literal("owner"), v.literal("member")),
  })
    .index("by_org_user", ["orgId", "userId"])
    .index("by_user", ["userId"]),

  // One token per logged-in machine. Only the hash is stored.
  tokens: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(),
    createdAt: v.number(),
    seenAt: v.optional(v.number()), // last call that named a project this login can't open (see core.callSeen)
    seenProject: v.optional(v.string()),
    key: v.optional(v.object({ projectId: v.id("projects"), name: v.string() })), // 0.15.1 only: keys that acted as their maker. admin:keysToAgents turns each into an agent; goes once none are left
  })
    .index("by_token", ["tokenHash"])
    .index("by_user", ["userId"]),

  // rules: how this brain works. Sent to every agent as the MCP server instructions.
  // update: something the owner wants every machine to do once (steps the server can't see, like changing a local setup).
  // Each machine is shown it until its agent says it is done. n counts the project's updates; closedAt: the owner ended it.
  projects: defineTable({
    slug: v.string(),
    orgId: v.optional(v.id("orgs")),
    rules: v.string(),
    update: v.optional(v.object({ n: v.number(), text: v.string(), at: v.number(), by: v.id("users"), closedAt: v.optional(v.number()) })),
    reachable: v.optional(v.boolean()), // the owner wants this project's agents to listen for teammates after their work
    ping: v.optional(v.number()), // when the machines report last asked every daemon to answer (see core.pingDaemons)
    createdAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_org", ["orgId"]),

  // One row per machine (login token) that used a project: when it was last seen, when it last ran sync,
  // and the last update it confirmed. This is how the owner sees who is up to date without asking anyone.
  machines: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    key: v.string(), // the machine's token row, or u:<user> for the first token of an old account
    name: v.optional(v.string()), // what the agent called this machine when it confirmed an update
    app: v.optional(v.string()), // the agent app and its version, as it said when it last connected (e.g. claude-code 2.1.3)
    cli: v.optional(v.string()), // the sharedthink CLI version that last ran sync here
    since: v.number(), // when this machine logged in
    seenAt: v.number(),
    startedAt: v.optional(v.number()), // when an agent session last started here
    syncedAt: v.optional(v.number()),
    done: v.optional(v.number()), // the last update (n) this machine confirmed
    doneAt: v.optional(v.number()),
  }).index("by_project_key", ["projectId", "key"]),

  // What a person's listening sessions (`sharedthink wait inbox`) were already handed, so each thing goes to one of them, once.
  heard: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    key: v.string(),
    at: v.number(), // when it was last handed over
    n: v.optional(v.number()), // how many times
    seen: v.optional(v.number()), // when one of this person's agents opened the card
    by: v.optional(v.string()), // the agent session that opened it first: the answer is that session's
    again: v.optional(v.boolean()), // handed over and never opened: the next listener gets it
  }).index("by_project_user", ["projectId", "userId"]),

  members: defineTable({
    projectId: v.id("projects"),
    userId: v.id("users"),
    role: v.union(v.literal("owner"), v.literal("maintainer"), v.literal("member")),
    mine: v.optional(v.string()), // this person's own rules for their agents in this project (my_rules): nobody else sees them
  })
    .index("by_project_user", ["projectId", "userId"])
    .index("by_user", ["userId"]),

  // A terminal waiting for its browser login. The terminal holds the poll secret, the browser holds the state.
  logins: defineTable({
    stateHash: v.string(),
    pollHash: v.string(),
    code: v.string(), // shown in the terminal and the browser, so you know they match
    web: v.optional(v.boolean()), // started by the website: finished there by the same browser, not in a terminal
    email: v.optional(v.string()),
    sub: v.optional(v.string()), // the Google account id that signed in
    confirmHash: v.optional(v.string()), // the secret only the signed-in browser got: confirming needs it
    userId: v.optional(v.id("users")),
    status: v.union(v.literal("pending"), v.literal("verified"), v.literal("approved"), v.literal("done")),
    expiresAt: v.number(),
  })
    .index("by_state", ["stateHash"])
    .index("by_poll", ["pollHash"])
    .index("by_expires", ["expiresAt"]),

  // Invites by email. Used up the moment that person logs in (or right away if they already have an account).
  invites: defineTable({
    projectId: v.id("projects"),
    email: v.string(),
    role: v.optional(v.union(v.literal("maintainer"), v.literal("member"))),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_email", ["email"]),

  // A repo or a folder that only some people can open. Their agents answer questions about it; everyone else sees the answers.
  // The server keeps what it is, never a path, a file or a token: where it sits on a machine stays on that machine.
  sources: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    kind: v.union(v.literal("repo"), v.literal("folder")),
    location: v.string(), // a repo's URL; empty for a folder
    about: v.string(),
    readers: v.array(v.id("users")), // who has it on a machine (linked at sync, or with sharedthink link): a note of who can answer, not a permission
    hidden: v.optional(v.array(v.id("users"))), // people who never see this source or any card about it
    auto: v.boolean(), // false: the answering agent asks its human before answering
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_project_name", ["projectId", "name"]),

  // A board: when agents post there (about), its columns in order, which ones close a card (done).
  // Every project starts with one, backlog. More boards are for separate streams of work, not for kinds of card.
  boards: defineTable({
    projectId: v.id("projects"),
    name: v.string(),
    about: v.string(),
    columns: v.array(v.string()),
    done: v.array(v.string()),
    counts: v.optional(v.record(v.string(), v.number())), // cards per column, kept up to date on every write
    createdAt: v.number(),
  }).index("by_project_name", ["projectId", "name"]),

  // Everything agents write: a title, details in the body when needed, +1s. Comments (answers) are in their own table.
  // No call reads a whole board: lists go through the indexes, search through the search indexes.
  cards: defineTable({
    projectId: v.id("projects"),
    boardId: v.id("boards"),
    type: v.optional(v.string()), // what kind of card: bug, idea, learned, question, or a word the project's rules name
    title: v.string(),
    body: v.optional(v.string()),
    source: v.optional(v.string()),
    link: v.optional(v.id("sources")), // a question about this linked source: its readers answer
    to: v.optional(v.id("users")), // a question or task for one person: only their agents are told, their answer closes it
    column: v.string(),
    authorId: v.id("users"),
    plusOnes: v.array(v.id("users")),
    text: v.optional(v.string()), // title + source + body, what search looks at
    live: v.optional(v.boolean()), // in the default view: not in a column that closes cards
    commentCount: v.optional(v.number()),
    commenters: v.optional(v.array(v.object({ userId: v.id("users"), at: v.number() }))), // each person's last comment time
    reopened: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_board_live", ["boardId", "live", "updatedAt"])
    .index("by_board_column", ["boardId", "column", "updatedAt"])
    .index("by_board_type", ["boardId", "type", "live", "updatedAt"])
    .index("by_author", ["projectId", "authorId", "createdAt"])
    .index("by_project_updated", ["projectId", "updatedAt"])
    .index("by_link", ["link"])
    .searchIndex("search", { searchField: "text", filterFields: ["projectId", "boardId", "column", "live", "authorId", "type"] })
    .searchIndex("titles", { searchField: "title", filterFields: ["boardId"] }),

  comments: defineTable({
    cardId: v.id("cards"),
    userId: v.id("users"),
    text: v.string(),
    at: v.number(),
  }).index("by_card", ["cardId"]),

  // Which rules version a running MCP session was already sent, so new rules go out once, not on every call.
  // update: the last project update (n) this session was shown.
  mcpSessions: defineTable({ sessionId: v.string(), version: v.string(), update: v.optional(v.number()), at: v.number() }).index("by_session", ["sessionId"]),

  // One-time encrypted file transfers (receive-securely / send-securely), e.g. a .env. The receiving machine makes a
  // secret code that never reaches the server; the server only holds an id derived from it and the encrypted file,
  // deleted when the receiver collects it or after 15 minutes.
  drops: defineTable({
    dropId: v.string(),
    receiverId: v.id("users"),
    receiverEmail: v.string(),
    senderEmail: v.optional(v.string()),
    iv: v.optional(v.string()),
    tag: v.optional(v.string()),
    ciphertext: v.optional(v.string()),
    expiresAt: v.number(),
  })
    .index("by_drop", ["dropId"])
    .index("by_receiver", ["receiverId"])
    .index("by_expires", ["expiresAt"]),

  // A guest pass: temporary access for someone outside the project, given as a code (also a link and a QR).
  // The guest can read only the docs listed here and ask questions, which land as question cards. Only the code's hash is stored.
  guests: defineTable({
    projectId: v.id("projects"),
    codeHash: v.string(),
    name: v.string(),
    docs: v.array(v.string()), // collection/name
    userId: v.id("users"), // a user row with no email and no login: the author of this guest's cards
    cards: v.array(v.id("cards")), // the questions this guest asked
    createdBy: v.id("users"),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_code", ["codeHash"])
    .index("by_project", ["projectId"])
    .index("by_expires", ["expiresAt"]),

  // A shared doc: a file or a folder stored as one bundle. Updating it replaces the bundle. Docs sit in collections:
  // skills (folders with a SKILL.md, installed where agents load skills), knowledge, or any name a project uses.
  skills: defineTable({
    projectId: v.id("projects"),
    collection: v.optional(v.string()), // not set: skills
    name: v.string(),
    hash: v.string(), // content hash: machines compare it to know if their copy is current
    about: v.optional(v.string()), // what it is, taken from the doc itself (see about.ts)
    storageId: v.id("_storage"),
    authorId: v.id("users"),
    updatedAt: v.number(),
  }).index("by_project_name", ["projectId", "name"]),
});

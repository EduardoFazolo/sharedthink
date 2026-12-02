# Working on sharedthink

## The CLI almost never changes

Every release of the npm package makes every member's machine download a new package on its next run. So:

- The CLI (`cli/`) only does what must run on the machine: log in, connect a repo, write files, run the daemon.
- Every decision, every list (which folders, which collections) and every sentence an agent reads comes from the
  server (`convex/`). A fix there reaches everyone with a deploy and nobody downloads anything.
- New features are actions on the existing MCP tools, never new tools: a session loads its tool list once.

Before changing anything in `cli/`:

1. Find the server or MCP way to do it.
2. Still think it has to be the CLI? Think again and research.
3. Still? Write down undeniable arguments why it can't be the API or MCP, then have a fresh, unbiased agent whose
   default answer is no argue against them until it agrees.

Only then change it, together with anything else that was waiting for a release.

## Also

- The server keeps old CLI versions and running sessions working: add fields, don't rename or remove them.
- No private names (people, companies, servers, deployments) anywhere in this repo, commit messages included.
- The version stays below 1.0.0: this is alpha.

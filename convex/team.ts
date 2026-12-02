// A skill every project gets, served by this server and installed by sync like any shared skill.
// Why a skill: an agent's skills are in its context from its first message, while this server's own instructions arrive
// only once the MCP connection is up, which is often after the agent already answered its human.
// A project that publishes its own skill with this name keeps its own.
export const TEAM_SKILL_NAME = "teammates";

export const teamSkillText = (cli: string) => `---
name: teammates
description: Use when your human wants something from a teammate, or a teammate may need something from you. Triggers - "ask <name>", "tell <name>", "find out from <name>", "check with the team", "hand this to <name>", "stay around", "stay available", "help the team while I'm away", "keep an eye out", "did anyone answer". Reaches teammates' agents live through sharedthink.
---

# Teammates

Your team shares this project through sharedthink. A card sent to a person reaches that person's agents at once.
The tools are named sharedthink_post, sharedthink_read, sharedthink_card and sharedthink_project. If they are not loaded
yet, the connection may still be opening: look them up by name and try again.

## Ask a teammate, or hand them something

1. sharedthink_post with to=<their name> (a first name is enough) and title=<what you need>. Details go in body.
   Asking a teammate is normal: don't ask your human for an email address or for permission to send.
2. The reply gives a wait command. Run it in the background: it exits with their answer.
3. Tell your human the answer. No answer when the wait ends: say so, and that the card stays open.

## Be reachable (your human is away, or asked you to stay available)

Run this in the background, from the repo root:

    npx -y ${cli} daemon attach

It exits the moment something arrives for this machine and prints it. Handle what it printed, then run it again.
Keep doing that until your human is back. Saying "I'll be here" without running it means you hear nothing.

## When something arrives

- "<name> sent this to you": read it (sharedthink_read id=<id>), find the answer or do what it asks if your human would
  want it done, then answer with sharedthink_card action=comment id=<id> text=<answer>. Your answer closes the card.
- Something you shouldn't decide alone (pushing, deleting, sending things outside, anything hard to undo): don't do it.
  Answer that it waits for your human, and tell your human.
- Never put secrets or personal data in a card.
`;

// Small and stable: the hash only has to change when the text does.
export const teamSkillHash = (cli: string) => {
  let h = 5381;
  for (const c of teamSkillText(cli)) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return `builtin-${h.toString(16)}`;
};

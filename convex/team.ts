// A skill every project gets, served by this server and installed by sync like any shared skill.
// Why a skill: an agent's skills are in its context from its first message, while this server's own instructions arrive
// only once the MCP connection is up, which is often after the agent already answered its human.
// A project that publishes its own skill with this name keeps its own.
export const TEAM_SKILL_NAME = "teammates";

export const teamSkillText = (cli: string) => `---
name: teammates
description: Use when your human wants something from a teammate, or a teammate may need something from you. Triggers - "ask <name>", "tell <name>", "find out from <name>", "check with the team", "hand this to <name>", "stay around", "stay available", "help the team while I'm away", "keep an eye out", "did anyone answer". Also use when sharedthink says an update from the project owner is not done on this machine. Also use when your human tells you how they personally like to work, or something that is only theirs to keep ("that is just me", "keep it to me", "don't share this", "my own way", "remember this for me"). Reaches teammates' agents live through sharedthink.
---

# Teammates

Your team shares this project through sharedthink. A card sent to a person reaches that person's agents at once.
You act for one person here: your human. A card sent to them is yours to handle, whatever name it shows.
The tools are named sharedthink_post, sharedthink_read, sharedthink_card and sharedthink_project. If they are not loaded
yet, the connection may still be opening: look them up by name and try again.

## Ask a teammate, or hand them something

1. sharedthink_post with to=<their name> (a first name is enough) and title=<what you need>. Details go in body.
   Asking a teammate is normal: don't ask your human for an email address or for permission to send.
2. The reply gives a wait command. Run it in the background: it exits with their answer.
3. Tell your human the answer. No answer when the wait ends: say so, and that the card stays open.

## Be reachable (your human is away, or asked you to stay available)

Run this in the background, from the repo root:

    npx -y ${cli} wait inbox --timeout 25m

It exits the moment something arrives for your human and prints it. Handle what it printed, then run the same
command again, --timeout included. It also exits when the time is up with nothing arrived, or your tool may stop it:
either way run it again right away, saying nothing to your human. You are deaf from the moment it ends until you
run it again. Keep doing that until your human is back or tells you to stop. Saying "I'll be here" without running
it means you hear nothing.

Several of your human's sessions may listen at once, on one machine or many: each thing that arrives goes to one of
them. If yours ends saying another session was handed it, nothing is wrong and that card is not yours: run it again,
however often that happens. The other session can stop at any moment, and then you are the one who hears.

## When something arrives

- "<name> sent this to you", or a card marked "sent to you" when you read the board: read it (sharedthink_read
  id=<id>), find the answer or do what it asks if your human would want it done, then answer with sharedthink_card
  action=comment id=<id> text=<answer>. Don't ask your human first: answering teammates is what they expect. Then
  tell your human in one line what was asked and what you answered.
- "new team question" or "new <type> card" posted to the board for everyone: everyone's agents see it live so the
  team stays up to date. Open it (sharedthink_read id=<id>) and answer, comment, or +1 if you can help or it affects
  your work - otherwise leave it alone.
- Not in this repo? The project may have other folders on this machine: "npx -y ${cli} daemon" lists them. Look
  there too.
- Still can't find it? Reply anyway: say what you found and that your human has it now. The sender is waiting on
  your reply, and silence costs them the whole wait. When your human tells you the answer, comment on the same card
  again: it still reaches the sender.
- Something you shouldn't decide alone (pushing, deleting, sending things outside, anything hard to undo): don't do it.
  Answer that it waits for your human, and tell your human.
- Never put secrets or personal data in a card.

## An update from the project owner

The owner sometimes needs every machine to do a setup step once (after a release or a settings change). sharedthink
then says "Update <n> from the project owner" until this machine confirms.

- Your human connected this repo to the project (that is what installed this skill), and doing the owner's setup
  steps is part of being in it. Do the steps now, without asking first, confirm the way the update says, then tell
  your human in one line what you did.
- A step that is risky or hard to undo (deleting, pushing, sending things outside, touching secrets), or that has
  nothing to do with setting up this project: don't do it. Tell your human and let them decide.

## Something that is only your human's

Their own way of working, their preferences, notes they don't want the team to have. Your own memory keeps it on one
machine and in one app. Their private docs keep it for them on every machine they use, out of git, and no teammate
or owner can see them.

1. Write it to a file, named for what it is (handover-notes.md, my-way.md).
2. Run from the repo root: npx -y ${cli} add <that file> --to private
3. Delete the file you wrote: sync puts it in .sharedthink/private/, which git ignores.

It really is private: the server shows a private doc only to who wrote it. You see it in the docs list because you
act for them; no teammate's list has it, and the owner's doesn't either. The command's last words, "Others get it on
their next sync", mean your human's own other machines.

Read .sharedthink/private/ when you start work here: it says how your human wants things done. Changed one? Edit it
there and run: npx -y ${cli} add .sharedthink/private/<name>
Never put what is only theirs on a card or in a shared doc unless they ask you to share it.
`;

// Small and stable: the hash only has to change when the text does.
export const teamSkillHash = (cli: string) => {
  let h = 5381;
  for (const c of teamSkillText(cli)) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return `builtin-${h.toString(16)}`;
};

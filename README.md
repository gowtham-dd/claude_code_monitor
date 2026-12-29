# Claude Monitor

A small dashboard for Claude Code on this PC: how much of your subscription limits is used and left, which agents are working in which project and what they are saying, and what happened in each session.

## Start

Double-click `start.cmd`. Your browser opens the dashboard. The monitor runs in the background without a window. To stop it, press **Turn off** at the top of the page.

It can also start by itself when you sign in to Windows, through a shortcut named Claude Monitor in your Startup folder. It then runs without opening the browser. To switch that off, open Windows Settings, Apps, Startup. If you move this folder, the shortcut must be made again.

You need Node.js 24 or newer, and Claude Code installed and signed in. There is nothing else to install. After the first time you can also bookmark `http://127.0.0.1:4830`.

## Pages

- **Live:** one screen with a globe in the center and your open chats around it. Lines join each chat to the globe, and dots move along them when messages pass. Your limits and today's work are on the left, messages on the right. Select a chat to see only its messages.
- **Tokens:** which chats use the most and why, warnings, and buttons to stop, end or remove a chat.
- **GitHub:** your contributions, and what is happening in which repo.
- **Activity:** tokens Claude wrote by day, model, project and session.
- **Sessions:** every saved session. Open one to see its messages, errors, slow steps, subagents and timeline.

Nothing scrolls. Long lists and texts have Next and Previous buttons. Only a phone or a very small window scrolls.

## Tokens

**Who uses the most** lists chats and subagents by their share of your use. The colors show why: old conversation sent again, new content, or Claude writing. **What fills it** shows the biggest files and results inside a chat. Everything in a chat is sent again with every step, so long chats cost more. Shares are estimates, because Anthropic does not publish how the limits are counted.

**Warnings** come in two kinds:

- **Unusual** shows a red button at the top, and a pop-up if **Alerts** is on. You get it when a chat uses tokens much faster than your own busy times, repeats the same step, keeps failing, works over 2 hours without a message from you, starts many subagents, or sends its whole history again and again. You also get it when a limit is running out or the day is very heavy.
- **Tip** only appears on this page, for example when a chat has become very long.

Warnings are worked out on this PC and use no tokens. The monitor never stops a chat by itself.

### Stop, end and remove

- **Stop** stops the current work and keeps the chat open. Only for chats started from this page. For other chats, use **End**.
- **End** closes the chat, also in Antigravity or a terminal. It happens at once, so a file being changed at that moment can be left half done. The chat is saved and can be continued. Programs it started keep running.
- **Remove** ends the chat if it is open and takes it out of Claude Code's history. Nothing is deleted. Its files move to `.claude/removed-by-claude-monitor`, and **Restore** under **Removed** puts them back.
- **Stop agent** stops one subagent, in chats started from this page. In other windows Claude Code does not allow this from outside, so you can only end the whole chat.

## GitHub

The top shows your contributions for the last year. GitHub counts commits once they reach the main branch, so work on `develop` is counted after it is merged.

**My repos** lists repos you worked in during the last 30 days, repos on this PC inside folders where you use Claude, and repos with an open Claude chat. **All recent** adds the other repos you can see that changed lately. Each repo shows who last changed it and on which branch, which Claude chats are working in it, and what is not committed or not pushed on this PC. Select a repo to see its latest activity and open pull requests.

It uses the GitHub CLI (`gh`) and the account signed in there. To change the account, run `gh auth login` and then `gh auth switch`. The page checks GitHub about every 5 minutes while it is open, or when you press Refresh.

## Jarvis

Press **Jarvis** at the top of any page, or leave **To** on **Jarvis** on the Live page. Ask a question, or say what to do:

- "Move SHOP-012 to done", "add a ticket for Website with sub tickets design and testing, high priority", "assign it to Ann too", "move it to the Marketing project", "delete that ticket"
- "Start a new chat in my-app to fix the login page", "tell the shop chat to run the tests", "end the accounting chat", "remove it"
- "Open tokens", "make today's summary and the tickets", "turn on voice"

Jarvis shows every step it did. Adding, changing and moving tickets, starting chats and sending messages happen at once, and most ticket changes have **Undo**. It first asks for your OK when something is deleted, ended or removed, when teammates are notified (a comment, or assigning them), when a description is replaced, and when an order has more than 5 steps. If it is not sure which ticket or chat you mean, it asks.

It cannot approve or answer Claude's permission requests. Those need your own press. Questions about chats use notes from your chats, tickets and repos. Orders are read by Claude's smallest model from a list of your ticket titles, chat titles, project, tag and people names, never your ClickUp key. The program itself, not Claude, checks and carries out each step.

## Daily summary

Press **Daily summary** for a work update of today or yesterday: one main ticket per project, with numbered sub tickets, and what is waiting for you. Claude writes it from your chats, so it can miss or mix up details. It is kept until you close the monitor.

### ClickUp tickets

Press **Make ClickUp tickets** in the summary. Each main ticket of the summary becomes a ticket and its sub headings become subtasks, without the longer text. Claude suggests the project and tags. They are assigned to you. Change anything you like and untick what you don't want. Nothing is sent to ClickUp until you press **Upload**. After that, your team can see the tickets.

If a ticket fails halfway, press upload again and it goes on where it stopped. Every status you can choose is one the project really has in ClickUp. Lists that are not for work, such as sales leads, are refused. Your ClickUp key is in `data/clickup-key`. Anyone with that key can use ClickUp as you. To change it, replace the text in that file. The list names, tags and titles of your own tickets are sent to Claude with the summary, but never the key.

Each question, summary or ticket draft is a short run of Claude's smallest model and uses a little of your Claude limit. Nothing runs until you ask.

## ClickUp page

**ClickUp** shows every ticket assigned to you, from all projects. They are grouped by status, with the same status names and colours as in ClickUp. Search, pick a status or project, or sort by last change, due date, priority, project, newest or name.

Select a ticket to see who it is assigned to, who created it, its sub tickets, comments, description and pictures. Select a picture to enlarge it, or a sub ticket to open it. You can change a ticket's heading, status, priority, due date, tags and sub tickets here. Each change is saved in ClickUp at once; for text, when you press Enter or leave the box. **New ticket** makes one and assigns it to you. **Delete** asks first, and then removes the ticket and its sub tickets for the whole team. ClickUp keeps deleted tickets in its Trash for a while. The page reads ClickUp again every minute while it is open. To move a ticket to another project, open it in ClickUp.

## Talk to Claude

Choose a project or chat in **To**, type, and press Enter.

- **A project** starts a new chat in that folder.
- **A chat you started here** gets your message directly. Select it on the map for **Stop Claude** and **Close chat**.
- **A chat open in another window**, such as Antigravity, is copied. Your message goes to the copy, because two programs writing to one chat can lose messages.
- **A closed chat** continues where it stopped. Open it from Sessions and press **Send a message to this chat**.

Chats started here ask you before they change files or run commands. They use your Claude limits like any other chat. If you turn the monitor off, they stop, and you can continue them later.

**Speak** turns speech into text. Your browser may send the sound to its maker to do this, so it asks you first.

## Approve here

Permissions, questions and plans appear over the globe, one at a time. **Decide later** puts them aside. Read the command or file, then choose. "Don't ask again" choices last only for that chat.

Chats started here always ask here. For chats in other windows, switch on **Approve here**. You can answer in either place, and the first answer counts. If no monitor page is open, those chats ask only in their own window.

**Approve here** adds one `PermissionRequest` entry to `settings.json` in your `.claude` folder. It runs only when Claude needs a permission. Switch it off to remove the entry. The file as it was before the last switch is kept in `data/settings-backup.json`.

## Alerts

Switch on **Alerts** and allow notifications in the browser. A pop-up appears when Claude finishes, gets stuck, needs you or uses tokens in an unusual way, if you are looking at something else. Keep the monitor open in a browser tab.

## Where the numbers come from

- **Limits** come from Claude Code's own `/usage` report, for the account signed in on this PC. They are checked every 5 minutes while the Live page is visible, or when you press Refresh. Checking uses none of your quota. If a Claude Code update ever changes that, the check stops and tells you.
- **Everything else** comes from the session files Claude Code saves in `.claude` on this PC. Work done on other devices is not included there.

## Privacy

- Watching never changes your Claude files and adds no delay to Claude's steps. The only setting it can change is the **Approve here** entry. Chat files are moved only when you press **Remove** or **Restore**. Chats you start here are saved by Claude Code like any other chat.
- `data/monitor.db` holds numbers, times, tool names, folder and branch names, pull request links, and session and subagent titles. It does not hold your messages, Claude's replies, commands or code.
- The Live page shows your conversations. Messages and step descriptions are read from Claude's files when needed, kept only in memory and never stored by this tool. Keep this in mind when you share your screen.
- Jarvis and the daily summary send parts of your chats to Claude, with the same account Claude Code uses. They are not saved as chats.
- GitHub is only read, never changed. The monitor never sees your GitHub sign-in, and keeps what it reads only in memory. If you ask Jarvis about repos, repo names, commit titles and team members' GitHub names are sent to Claude with your question.
- Voice is off until you turn it on, and uses only voices installed on this PC.
- It never sees your Claude login. The page only opens on this PC and needs the private key in `data/token`. Anyone with that key can give Claude tasks on this PC, so keep it and the start link private.

Claude Code deletes old session files, but the numbers already in `monitor.db` stay. Keep that file if you want long-term history.

## If something looks wrong

If the page says it is not connected, the monitor is off. Double-click `start.cmd` to start it. `data/log.txt` says when and why the monitor stopped.

Claude Code's file format is not a published standard and can change with an update. If records cannot be read, a yellow bar appears at the top. `lib/reader.js` reads the session files and `lib/usage.js` reads the limits.

## Settings

Set these before starting, if needed: `PORT` (default 4830), `CLAUDE_CONFIG_DIR` (default `.claude` in your user folder), `MONITOR_DATA` (default `data`), `CLAUDE_PATH` (full path of `claude.exe`, if it is not found).

Run the tests with `npm test`. The globe's map comes from Natural Earth, which is in the public domain.

# Claude Monitor

A small dashboard for Claude Code on this PC: how much of your subscription limits is used and left, which agents are working in which project and what they are saying, and what happened in each session.

## Start

Double-click `start.cmd`. Your browser opens the dashboard. The monitor runs in the background without a window. To stop it, press **Turn off** at the top of the page.

It can also start by itself when you sign in to Windows, through a shortcut named Claude Monitor in your Startup folder. It then opens the browser once a day, with your plan for the day. To switch that off, open Windows Settings, Apps, Startup. If you move this folder, the shortcut must be made again.

You need Node.js 24 or newer, and Claude Code installed and signed in. There is nothing else to install. After the first time you can also bookmark `http://127.0.0.1:4830`.

## Pages

- **Live:** one screen with Jarvis in the center and your open chats around it. Lines join each chat to Jarvis, and a star moves along them when a message passes. Your limits and today's work are on the left, messages on the right. Select a chat to see only its messages.
- **Tokens:** which chats use the most and why, warnings, and buttons to stop, end or remove a chat.
- **GitHub:** your contributions, and what is happening in which repo.
- **Activity:** tokens Claude wrote by day, model, project and session.
- **Sessions:** every saved chat, sorted by project, with a search. Open one to see its messages, errors, slow steps, subagents and timeline.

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

## Sessions

Chats are grouped by project. If you open Claude in a folder that holds many projects, the monitor looks at which project the chat worked in most. **Edit** changes a chat's name or project, or puts it in a group of your own.

- **Search** looks in titles, your messages and Claude's replies, for example "where did we fix the login". The first search takes some seconds. It uses no tokens. Text that looks like a key or token is hidden in the results.
- **Pin** keeps a chat at the top. **Finish** hides it under **Finished**. It comes back by itself when it is used again.
- **Continue** opens the message box for that chat.

Pins, names and groups are kept in `data/chats.json`. Claude's own files are not changed.

## Plan for today

The first time you look at the monitor each day, from 5 in the morning, it shows what was done on your last working day, what is still open, and today's ClickUp tickets: late and due ones first, then those in work. Press **Day plan** on the Live page to see it again.

If no monitor page is open when the PC starts or wakes up, the browser opens once with the plan. Untick **Show this plan every morning** to stop both. The plan itself uses no tokens.

## Evening draft

Every evening at 21:00 the daily summary and its ClickUp tickets are prepared, and Windows shows an alert, also when no monitor page is open. The alert carries the name Windows PowerShell, because the monitor is not an installed app. Press **Draft ready** at the top of the page to check it. **Nothing goes to ClickUp until you press Update.**

Change the time or switch it off at the bottom of the plan. If the PC was off at that time, the draft is made at the next start. Days without chats, and days whose tickets you already uploaded, are skipped. If it does not work, it tries again twice, 10 minutes apart.

## Notes (the bell)

The bell at the top has two lists. A number shows that something important is new.

### AI news

New models, changes in the API docs and the most talked about stories of the last 10 days, each with a link. **Models**, **Docs** and **Hot** show only those. It reads the news of OpenAI, Anthropic, Google, Google DeepMind and Mistral, the API release notes of Claude, OpenAI, Gemini and DeepSeek, OpenRouter's list of new models of all companies, Hacker News, TechCrunch and The Verge. No API key is needed.

It looks every 2 hours, and when you open it. Claude's smallest model picks what matters and writes the short text, at most 4 times a day. In between, new items appear with their own title. The text is short and can be wrong, so open the link before you count on it. You can also ask Jarvis "what is new in AI?".

### Repos

- **AI** and **Security:** GitHub repos that get many new stars now, with one line about what each does. They come from GitHub's trending pages and from its search for new and well-known repos.
- **My feed:** what the people you follow on GitHub starred, and new versions of repos you starred, from the last 45 days.

It looks every 6 hours. Claude's smallest model writes the short text, at most twice a day. Search results on GitHub contain fake copies of known programs, so repos with one person, no forks and no discussion are left out. That is not a safety check: look at the code before you run it. You can also ask Jarvis "which security repos are trending?".

### My notes

- **Free reset:** if Anthropic has announced free limit resets, who gets them, the last day, and how to use one. The monitor cannot see if your account has one left. **Check my account** opens the Claude page that shows it.
- **Offers**, such as 2x usage: until when, and how to use them.
- **Your limits:** when a limit was refilled early or is full again, or when much of the week is unused shortly before it resets.
- **New features** of Claude Code, and how to use them.

It looks every 6 hours. A new offer also gives a Windows alert. Times are in your PC's time zone. Claude writes the notes from Anthropic's pages and can make mistakes, so open **Read the rules** before you count on an offer.

## GitHub

The top shows your contributions for the last year. GitHub counts commits once they reach the main branch, so work on `develop` is counted after it is merged.

**My repos** lists repos you worked in during the last 30 days, repos on this PC inside folders where you use Claude, and repos with an open Claude chat. **All recent** adds the other repos you can see that changed lately. Each repo shows who last changed it and on which branch, which Claude chats are working in it, and what is not committed or not pushed on this PC. Select a repo to see its latest activity and open pull requests.

It uses the GitHub CLI (`gh`) and the account signed in there. To change the account, run `gh auth login` and then `gh auth switch`. The page checks GitHub about every 5 minutes while it is open, or when you press Refresh.

## Jarvis

Press **Jarvis** at the top of any page, or the picture of Jarvis on the Live page. Ask a question, or say what to do:

- "Move SHOP-012 to done", "add a ticket for Website with sub tickets design and testing, high priority", "assign it to Ann too", "move it to the Marketing project", "delete that ticket"
- "Start a new chat in my-app to fix the login page", "tell the shop chat to run the tests", "end the accounting chat", "remove it"
- "Open tokens", "make today's summary and the tickets", "turn on voice"

Jarvis shows every step it did. Adding, changing and moving tickets, starting chats and sending messages happen at once, and most ticket changes have **Undo**. It first asks for your OK when something is deleted, ended or removed, when teammates are notified (a comment, or assigning them), when a description is replaced, and when an order has more than 5 steps. If it is not sure which ticket or chat you mean, it asks.

It cannot approve or answer Claude's permission requests. Those need your own press. Questions about chats use notes from your chats, tickets and repos. Orders are read by Claude's smallest model from a list of your ticket titles, chat titles, project, tag and people names, never your ClickUp key. The program itself, not Claude, checks and carries out each step.

## Daily summary

Press **Summary** for the work of today or yesterday: your ClickUp cards, and under each one the main results of the day as short sub tasks. Claude writes them from your chats, so it can miss or mix up details. Summaries of the last 45 days with one are kept in `data/days.json`.

- Only chats in your **work folder** count. Set it at the bottom of the day plan. Leave it empty to use all folders. Chats about this monitor are never counted.
- Tests, checks, git work and setup on your own PC are left out.
- What is still waiting for you is shown in the day plan. It is not sent to ClickUp.

### Updating ClickUp

Untick what you don't want, then press **Update cards in ClickUp**. The sub tasks go under the cards that are already there:

- The work of a day goes in as **in progress**. With the update of a later day, it is finished (done, or closed if the project has no done). These lines are under **From earlier days**. Untick what is not finished yet. Only sub tickets that are yours or nobody's, and that are in progress, are listed.
- A card without new work is shown too, if it still has such lines.
- Work that continues a sub ticket which is already there does not make a second one. That one stays in progress.
- A card that is finished in ClickUp stays unticked. Tick it to open it again.
- Work without a card is shown as **No card yet** and is not sent. Press **Choose a card** to pick one, or to make a new ticket in a project.
- Press **Change** to move work to another card, or to edit lines and statuses. After the update, the monitor remembers the card for the next days.

New tickets are assigned to you. Nothing is sent to ClickUp until you press **Update**. After that, your team can see the tickets.

If a ticket fails halfway, press Update again and it goes on where it stopped. Every status you can choose is one the project really has in ClickUp. Lists that are not for work, such as sales leads, are refused. Your ClickUp key is in `data/clickup-key`. Anyone with that key can use ClickUp as you. To change it, replace the text in that file. The list names, tags, and titles of your own tickets and their sub tickets are sent to Claude with the summary, but never the key.

Each question, summary or ticket draft is a short run of Claude's smallest model and uses a little of your Claude limit. Apart from the evening draft and the bell, nothing runs until you ask. The bell uses Claude only when there is news, at most 4 times a day for each of its two lists.

## ClickUp page

**ClickUp** shows every ticket assigned to you, from all projects. They are grouped by status, with the same status names and colours as in ClickUp. Search, pick a status or project, or sort by last change, due date, priority, project, newest or name.

Select a ticket to see who it is assigned to, who created it, its sub tickets (newest first, with today's marked), comments, description and pictures. Select a picture to enlarge it, or a sub ticket to open it. You can change a ticket's heading, status, priority, due date, tags and sub tickets here. Each change is saved in ClickUp at once; for text, when you press Enter or leave the box. **New ticket** makes one and assigns it to you. **Delete** asks first, and then removes the ticket and its sub tickets for the whole team. ClickUp keeps deleted tickets in its Trash for a while. The page reads ClickUp again every minute while it is open. To move a ticket to another project, open it in ClickUp.

**Comments:** write under the comments and press **Comment** (or Ctrl + Enter). Press **Reply** on a comment to answer it. Add files with **Attach files**, drop them on the box, or paste a screenshot. Your team sees comments at once. ClickUp does not let other programs put a file inside a comment, so the file is added to the ticket and the comment links to it. Files can be up to 100 MB, or less if your ClickUp plan allows less.

**Start Claude** begins a chat about the ticket. It fills in the heading, description, open sub tickets, comments and up to 6 pictures. Check the message, choose the folder, and press **Start Claude**. If you tick the box, the ticket goes to in progress. The folder is remembered for next time, and **Open chat** on the ticket brings you back to the chat. You can also tell Jarvis: "start Claude on the checkout ticket".

## Talk to Claude

Select a chat on the Live page. Write in the box under its messages and press Enter.

- **New chat**, above the messages, starts one in the project folder you choose.
- **A chat you started here** gets your message directly. Select it on the map for **Stop Claude** and **Close chat**.
- **A chat open in another window**, such as Antigravity, is copied. Your message goes to the copy, because two programs writing to one chat can lose messages.
- **A closed chat** continues where it stopped. Open it from Sessions and press **Send a message to this chat**.

Chats started here ask you before they change files or run commands. They use your Claude limits like any other chat. If you turn the monitor off, they stop, and you can continue them later.

**Speak**, here and in the Jarvis panel, turns speech into text. Your browser may send the sound to its maker to do this, so it asks you first.

## Approve here

Permissions, questions and plans appear over the Live screen, one at a time. **Decide later** puts them aside. Read the command or file, then choose. "Don't ask again" choices last only for that chat.

Chats started here always ask here. For chats in other windows, switch on **Approve here**. You can answer in either place, and the first answer counts. If no monitor page is open, those chats ask only in their own window.

**Approve here** adds one `PermissionRequest` entry to `settings.json` in your `.claude` folder. It runs only when Claude needs a permission. Switch it off to remove the entry. The file as it was before the last switch is kept in `data/settings-backup.json`.

## Alerts

Switch on **Alerts** and allow notifications in the browser. A pop-up appears when Claude finishes, gets stuck, needs you or uses tokens in an unusual way, if you are looking at something else. Keep the monitor open in a browser tab. The evening draft has its own Windows alert and does not need this switch.

## Where the numbers come from

- **Limits** come from Claude Code's own `/usage` report, for the account signed in on this PC. They are checked every 5 minutes while the Live page is visible, or when you press Refresh. Checking uses none of your quota. If a Claude Code update ever changes that, the check stops and tells you.
- **Everything else** comes from the session files Claude Code saves in `.claude` on this PC. Work done on other devices is not included there.

## Privacy

- Watching never changes your Claude files and adds no delay to Claude's steps. The only setting it can change is the **Approve here** entry. Chat files are moved only when you press **Remove** or **Restore**. Chats you start here are saved by Claude Code like any other chat.
- `data/monitor.db` holds numbers, times, tool names, folder and branch names, pull request links, and session and subagent titles. It does not hold your messages, Claude's replies, commands or code.
- The Live page shows your conversations. Messages and step descriptions are read from Claude's files when needed, kept only in memory and never stored by this tool. The same goes for the search in old chats. Only the daily summaries are saved, in `data/days.json`. Keep this in mind when you share your screen.
- Jarvis and the daily summary send parts of your chats to Claude, with the same account Claude Code uses. They are not saved as chats.
- GitHub is only read, never changed. The monitor never sees your GitHub sign-in, and keeps what it reads only in memory. If you ask Jarvis about repos, repo names, commit titles and team members' GitHub names are sent to Claude with your question.
- **Start Claude** sends the ticket's text, comments and pictures to Claude, with the same account. Which chat and folder belong to a ticket is saved in `data/ticket-chats.json`.
- For the bell, the monitor reads Anthropic's public help pages (support.claude.com) and the Claude Code change list on GitHub. It sends nothing about you. For the AI news it reads the public pages listed above in the same way. The notes are saved in `data/news.json` and `data/ainews.json`. For the repos it reads GitHub's public trending pages, and asks GitHub through `gh` for the rest. It only reads. The list is saved in `data/repos.json`.
- Voice is off until you turn it on, and uses only voices installed on this PC.
- It never sees your Claude login. The page only opens on this PC and needs the private key in `data/token`. Anyone with that key can give Claude tasks on this PC, so keep it and the start link private.

Claude Code deletes old session files, but the numbers already in `monitor.db` stay. Keep that file if you want long-term history.

## If something looks wrong

If the page says it is not connected, the monitor is off. Double-click `start.cmd` to start it. `data/log.txt` says when and why the monitor stopped.

Claude Code's file format is not a published standard and can change with an update. If records cannot be read, a yellow bar appears at the top. `lib/reader.js` reads the session files and `lib/usage.js` reads the limits.

## Settings

Set these before starting, if needed: `PORT` (default 4830), `CLAUDE_CONFIG_DIR` (default `.claude` in your user folder), `MONITOR_DATA` (default `data`), `CLAUDE_PATH` (full path of `claude.exe`, if it is not found).

Run the tests with `npm test`. The license of the fonts is in `public/fonts-license.txt`.

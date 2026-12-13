# <img src="public/icons/kodehub-copper-128.png" width="48" height="48" alt=""> KodeHub

KodeHub is a practice journal for KodeKloud Engineer, built for Chrome and Brave. Sync a practice page to record newly completed tasks, log a lab or study session, and see how much you’ve done today. Your journal lives in your browser. You can also publish your progress to a GitHub repository you choose.

![KodeHub practice journal showing the daily goal, session timer, recent practice and weekly activity](assets/screenshots/full-dashboard.png)

## Install KodeHub

Download the extension ZIP from the [latest release](https://github.com/NishantJLU/kodehub/releases/latest) and extract it. In `chrome://extensions` or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder containing `manifest.json`.

If you already use an unpacked copy, extract the new files into that same folder and click **Reload** on the existing KodeHub entry to keep your local journal and settings.

### Build from source

With Git, Node.js 20 or later, and npm installed, run:

```sh
git clone https://github.com/NishantJLU/kodehub.git
cd kodehub
npm ci
npm run build
```

1. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
2. Enable **Developer mode**, choose **Load unpacked**, and select the generated **dist** folder.
3. Pin the copper **K** to your toolbar. Open your signed-in [KodeKloud Engineer practice page](https://engineer.kodekloud.com/practice), click KodeHub, and choose **Sync**.

To update an existing checkout, run `git pull --ff-only`, `npm ci`, and `npm run build`. Then click **Reload** on the existing KodeHub entry in your browser’s extensions page.

## How the daily count works

KodeHub scans the **Active Practice** page as it loads, when course progress changes, and when you return to the tab. You can also choose **Sync** in the popup. The first scan saves a baseline. If a track starts at 12 completed tasks and a later scan finds 15, KodeHub records three tasks on the day it sees the increase. Open **Course task totals** in the popup to see each tracked course’s cumulative progress.

The toolbar badge follows the daily goal in the popup. It shows today’s task count when you have task entries. Otherwise it uses today’s logged questions. Labs, lessons, and study time have their own totals. The badge clears when the count is zero and refreshes at local midnight.

<img src="assets/screenshots/popup-dashboard.png" width="320" alt="KodeHub popup with the daily count, weekly activity, and shortcuts to log an activity or open the dashboard">

## Use the journal

- **Log Activity** adds a manual entry. Open **Activity Log** in the dashboard to review or correct it.
- **Session timer** tracks time spent studying a course. Choose **Save session** to record the activity.
- **Goals & Targets** sets daily practice targets. **Analytics & Trends** shows activity over time.
- **Data & Settings** includes export and import controls for backing up your journal.

## Publish progress to GitHub

Local tracking works without a GitHub account. To publish, open **Dashboard → GitHub Sync** and select **Connect GitHub** after entering a personal access token. For an existing repository, use a fine-grained token scoped to that repository with **Contents** read and write access.

Select the destination under **Target Progress Repository**. Use **Push to GitHub Now** for a manual update, or enable **Automatic GitHub Push** to publish new progress after local scans. If the GitHub branch moves during a push, KodeHub retries against the latest commit. Failed pushes show the error and a retry control. KodeHub stores the token in the extension’s local browser storage. [Example progress repository](https://github.com/NishantJLU/kodekloud-progress)

## Sync completed practices

1. Sign in to KodeKloud Engineer and open **Active Practice → Completed**. KodeHub reads the practice names and displayed completion dates from that tab.
2. Open **Dashboard → Completed Practices** to see how many practices the last scan found, how many were new, and which entries are **Published** or **Pending**.
3. With **Automatic GitHub Push** enabled, newly found practices are published to your linked repository. When you return to the Completed tab, KodeHub retries any saved practices it has yet to publish to the selected repository. With automatic push off, choose **Push to GitHub** for a manual update. If a push fails, check the displayed error and choose **Retry GitHub sync**.

GitHub lists these records under **Completed practices**, above the active-track task totals. Repeat scans preserve existing records and merge entries by practice name and completion date. Use the dashboard’s **Published** status to confirm that KodeHub verified the push. [Example completed practices](https://github.com/NishantJLU/kodekloud-progress#completed-practices)

## Save practice solutions

Open **Save solution** from the popup or **Solutions** from the dashboard. When opened from a KodeKloud tab, the form includes the practice link. Enter your title and paste your own code, commands, or notes.

Solutions are saved locally by default. To publish one, select **Include on GitHub** and review the repository and branch before saving. With **Automatic GitHub Push** enabled, KodeHub queues the upload as soon as you save. You can also use **Push pending solutions**. Each published entry has a folder under `Solutions/` with its original file and a short README.

## Development

The popup and dashboard use React and TypeScript. A Manifest V3 content script reads the practice page, and the background worker compares snapshots, updates the badge, and coordinates GitHub pushes.

```sh
npm test         # Run the Vitest suite
npm run build    # Type-check and build the unpacked extension in dist/
npm run package  # Build and create a versioned extension ZIP
```

To test the built extension in Chromium, run `npx playwright install chromium`, `npm run build`, and `npm run test:browser`. The test uses sanitized practice cards and a mocked GitHub API to exercise new task counts, completed practices, solution publishing, and recovery from a branch conflict.

The [content script](src/content/kodekloud.ts), [sync comparison](src/services/sync.service.ts), and [daily statistics](src/utils/analyticsCalculator.ts) are the starting points for changes to progress tracking.

Maintained by Nishant Singh. [GitHub](https://github.com/NishantJLU) · [LinkedIn](https://www.linkedin.com/in/nishantsingh-dev/) · [MIT license](LICENSE)

---
name: cd-kit-flags
description: How a feature goes from an idea to every user in this repository, behind a feature flag. Use it when you plan a feature or write its issue, before you change anything that users can see, and whenever you add, test, release, fix or remove a feature flag, edit flags.json, write a "Flag:" line in a pull request, or are asked who has a feature.
---

<!-- Installed by cd-kit and kept current by its update pull requests. Don't edit it: put rules of your own in the repository's agent instructions. -->

# Feature flags

A merge deploys to production, and a flag decides who sees it. New behaviour ships hidden, a person tries it on the production site, and users get it when that person says so on the features page, without a deploy.

One feature has one flag and one open issue of its own. Cloudflare Flagship is the only place that knows who has a feature. `flags.json` only says which features the code asks for. Keep no second list of flags in the code, a cookie or a database.

## Plan it on GitHub, before any code

The features page and the project board read GitHub, so a feature that is not an issue does not exist for anybody else.

1. Search the open and closed issues first. If the feature is there, continue it.
2. One feature is one issue of the type **Feature**: `gh api -X PATCH repos/{owner}/{repo}/issues/<number> -f type=Feature`. Its title says what a user can then do. The features page shows it as planned from that moment.
3. Give it the milestone of the goal it belongs to. A feature of several features is too big: make each one an issue, under one parent issue.
4. Split it into sub-issues, one for each pull request, and mark what must come first with "blocked by". Use GitHub's own links, not a list or a "blocked by #12" in the text:

   ```sh
   # Issue <sub-issue> is a part of <parent>
   gh api -X POST repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id="$(gh api repos/{owner}/{repo}/issues/<sub-issue> --jq .id)"

   # Issue <issue> can't start before <blocker> is closed
   gh api -X POST repos/{owner}/{repo}/issues/<issue>/dependencies/blocked_by -F issue_id="$(gh api repos/{owner}/{repo}/issues/<blocker> --jq .id)"
   ```

   Write the number that GitHub shows, such as 12, in each `<…>`. Never send that number itself: the calls want the ID behind it, which the inner call looks up, and GitHub takes a small number for the ID of a stranger's issue and links that one. `-F` sends the ID as a number, as GitHub asks. Then read the links back, and see that each one is in this repository:

   ```sh
   gh api repos/{owner}/{repo}/issues/<parent>/sub_issues --jq '.[].html_url'
   gh api repos/{owner}/{repo}/issues/<issue>/dependencies/blocked_by --jq '.[].html_url'
   ```

Add no second list: no plan in a file, no label or column that repeats what the flag says.

## Does this change need a flag?

- **Yes:** users would see something new or different, or it is one step of a feature that is not finished.
- **No:** a fix, a refactoring, a dependency, a text that is edited in a CMS. Write `Flag: none, <why users may see this at once>` in the pull request.
- A flag covers a feature, not a page. A page with a draft status and a flag has two locks: use one.

## Add it, in the feature's first pull request

1. Take the feature's issue, of the type Feature. If there is none, plan it first (above).
2. Add the flag to `flags.json`, at the root of the repository:

   ```json
   "new-checkout": {
     "what": "The checkout in one step instead of three",
     "issue": 12,
     "try": "https://example.com/checkout",
     "shows": "Pay in one step"
   }
   ```

   - `what` is one sentence for a person who does not read code.
   - `try` is the page where the feature shows.
   - `shows` is a piece of that page's HTML that only the new version has, exactly as the server sends it: a heading, a sentence, an `id`. After each deploy cd-kit asks the site for it, signed out, under many spellings of the address, and raises an alarm if a stranger gets it. A piece that never appears protects nothing, so look at the HTML with the feature on, and off.
   - `files` is optional: a list of paths that must stay closed too, such as `["/downloads/new-guide.pdf"]`.
3. Ask for the flag **once**, where the new behaviour starts, with `cd-kit/features.ts`:

   ```ts
   import { withFeatures } from "<path to>/cd-kit/features";

   // Around the Worker's whole fetch, once. Pass isOn on to the code that needs it.
   return withFeatures(request, { flags: env.FLAGS }, async (isOn) =>
     (await isOn("new-checkout", visitorId)) ? newCheckout(request, env) : checkout(request, env),
   );
   ```

   - **An answer that depends on a flag is never cached**, for testers and users alike: a cache would give a tester's page to users. `withFeatures` sees to the headers of every answer for which `isOn` was called. Never call `env.FLAGS` yourself (the check of the pull request fails), never change the cache headers after it, and never put such an answer, or a part of it, into a cache by hand (`caches.default`, KV, a variable of the module).
   - Ask before the page starts. `isOn` says no once the answer has left, for example from a component that is rendered while the page is streamed.
   - `env.FLAGS` is the Flagship binding. A client of OpenFeature works in its place.
   - Don't create the flag in Cloudflare. The first click on the features page does, and until then `isOn` says no.
   - `visitorId` must be the same on every visit of a person, because a percentage follows it.
   - Every Worker asks Flagship itself. Never pass an answer on to another service: it goes stale, and the page and the API then disagree.
   - A static page must go through the Worker while its flag exists. Decide on the address as the site serves it, not as it was typed: `/checkout`, `/checkout/`, `//checkout` and `/%63heckout` can all be the same page.
   - Browser code asks an endpoint of the Worker. **Everybody can read the JavaScript, the images and the texts that the site sends, also of a feature that is off.** So nothing secret goes there, and an API behind the feature asks for the flag itself.
4. Test both versions. Every test of the repository runs with the flag off, as users have it. **Add tests of the new version**, where the repository's `test:flag` script looks for them:
   - CI runs that script for the flag in your `Flag:` line, twice: `CD_TEST_FLAG=new-checkout CD_TEST_FLAG_STATE=on` must pass, and the same with `off` must fail. Run both before you push.
   - Ask for what a person would use, on the page as the server sends it, in every language and place where the feature shows. That the code contains the flag's name proves nothing.
   - If the tests also pass with the flag off, don't change the script. Either users would see the feature already, or the tests don't ask for anything new.
   - Without a `test:flag` script in `package.json` CI tests nothing with the flag on. Say so to the person you work for, and offer to write one: it starts the site as the repository's other tests do, with this flag on in Cloudflare's local store, `npx wrangler flagship flags create <app id> "$CD_TEST_FLAG" --default-variation on --local --persist-to <state folder>`. **Never run that command without `--local` and `--persist-to`: it would change the real flag.**
   - Small parts can have a stand-in for the binding: `{ getBooleanValue: async () => true }`.
5. Write in the pull request `Flag: new-checkout` and `Part of #12`, which links it to the feature, and `Closes #13` for the sub-issue it finishes. Never `Closes #12`: the issue of the feature stays open until the flag is gone.

Every later pull request of the feature has the same `Flag:` and `Part of` lines and reuses the flag.

## While the pull request is open

Other pull requests are merged in the meantime. Where the repository has `cd-keep-prs-current.yml`, cd-kit merges the main branch into yours by itself, when yours becomes ready and after each merge, as long as git can do that alone. So the branch on GitHub may have a merge commit that you don't have: fetch and merge it before your next push, and never force-push over it.

- **The label `needs-merge`** says that git could not do it alone. The comment has the files, if git names any. Merge `origin/main` into the branch (no rebase, no force-push), keep both sides' changes, run the tests, and change nothing else. The label and the comment go away by themselves once your merge commit is there.
- **A comment that names another pull request to merge first** says that the two conflict with each other. Tell the person who merges. Once the other one is merged, yours gets `needs-merge`, and you do the same.

## After the merge

Nobody has the feature yet. It waits on the features page (the repository variable `CD_FLAGS_PANEL` has its address), where a person turns it on for their own browser, tries it on the production site, says whether it works, and releases it.

**That is a person's work, not yours.** Don't change a flag in any way: not on the page, not in the Cloudflare dashboard, not through Cloudflare's API or `wrangler`. When you see that a feature harms users, say so at once to the person you work for and on the feature's issue: **Turn off for users** on the page takes it back within a minute.

You can't see who has a feature. When somebody asks, send them to the page.

## When a stranger can see it

If the run of `cd-flags` fails because everyone gets a feature that is off, fix that before anything else. The run names the addresses. Close them in the code, in another pull request with the same `Flag:` line. Don't change `shows` to silence it, unless the piece is on today's page too.

## Fix it

After somebody pressed **It is broken**, users no longer have the feature, and the page shows what is wrong. Repair it in another pull request with the same `Flag:` line, and with a test that fails without the repair. Don't revert the code only to hide it, and don't add a second flag. Once it is merged, the feature waits for a test again.

## Remove it

Two weeks after everyone has the feature, the page asks for its removal, and a person creates the issue "Remove the flag …". Open the last pull request: delete the old path, the check of the flag and its entry in `flags.json`, with the same `Flag:` line, and move its tests to the ones that always run. A person then deletes the flag in the Cloudflare dashboard and closes the issue, because an older version that comes back with a rollback would still ask for it.

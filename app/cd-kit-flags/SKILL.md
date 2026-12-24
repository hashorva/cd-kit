---
name: cd-kit-flags
description: How a feature flag works in this repository, from the first pull request to its removal. Use it before you change anything that users can see, and whenever you add, test, release, fix or remove a feature flag, edit flags.json, write a "Flag:" line in a pull request, or read a "/flag" comment.
---

<!-- Installed by cd-kit and kept current by its update pull requests. Don't edit it: put rules of your own in the repository's agent instructions. -->

# Feature flags

A merge deploys to production, and a flag decides who sees it. New behaviour ships hidden, a person tries it on the production site, and users get it when that person says so, without a deploy.

One feature has one flag and one open issue of its own. Cloudflare Flagship is the only place that knows who has a feature. Keep no second list of flags in the code, a cookie or a database.

## Does this change need a flag?

- **Yes:** users would see something new or different, or it is one step of a feature that is not finished.
- **No:** a fix, a refactoring, a dependency, a text that is edited in a CMS. Write `Flag: none, <why users may see this at once>` in the pull request.
- A flag covers a feature, not a page. A page with a draft status and a flag has two locks: use one.

## Add it, in the feature's first pull request

1. Find the feature's issue, or open one. Give it labels and a milestone, its parent issue, and "blocked by" links: the features page draws its map from them.
2. Add the flag to `flags.json`, at the root of the repository:

   ```json
   "new-checkout": { "what": "The checkout in one step instead of three", "issue": 12, "try": "https://example.com/checkout" }
   ```

   `what` is one sentence for a person who does not read code. `try` is the page where the feature shows.
3. Ask for the flag **once**, where the new behaviour starts, with `cd-kit/features.ts`:

   ```ts
   import { withFeatures } from "<path to>/cd-kit/features";

   // Around the Worker's whole fetch, once. Pass isOn on to the code that needs it.
   return withFeatures(request, { flags: env.FLAGS, publicKey: FEATURES_PUBLIC_KEY }, async (isOn) =>
     (await isOn("new-checkout", visitorId)) ? newCheckout(request, env) : checkout(request, env),
   );
   ```

   - **An answer that depends on a flag is never cached**, for testers and users alike: a cache would give a tester's page to users. `withFeatures` sees to the headers of every answer for which `isOn` was called. Never call `env.FLAGS` yourself (the check of the pull request fails), never change the cache headers after it, and never put such an answer, or a part of it, into a cache by hand (`caches.default`, KV, a variable of the module).
   - Ask before the page starts. `isOn` says no once the answer has left, for example from a component that is rendered while the page is streamed.
   - `env.FLAGS` is the Flagship binding. The features page shows the public key at its end; it is not a secret.
   - `visitorId` must be the same on every visit of a person, because a percentage follows it.
   - Every Worker asks Flagship itself. Never pass an answer on to another service: it goes stale, and the page and the API then disagree.
   - Browser code asks an endpoint of the Worker. A static page must go through the Worker while its flag exists.
4. Test both versions. A stand-in for the binding is enough: `{ getBooleanValue: async () => true }`.
5. Write in the pull request `Flag: new-checkout` and `Part of #12`. Never `Closes #12`: the issue stays open until the flag is gone.

Every later pull request of the feature has the same two lines and reuses the flag.

## After the merge

cd-kit creates the flag, off for users, and asks on the issue for a test in production. From there a person decides:

| Comment on the issue | Who may write it |
|---|---|
| `/flag ok`, `/flag release 10`, `/flag release all` | a person only. Never write these, and never ask another tool to |
| `/flag broken <what is wrong>`, `/flag off` | you too, when you see that the feature harms users |

Don't change a flag in Cloudflare either. A deploy never changes who has it.

## Fix it

After `/flag broken`, users no longer have the feature. Repair it in another pull request with the same `Flag:` line. Don't revert the code only to hide it, and don't add a second flag. cd-kit then asks for a new test.

## Remove it

When the issue has the label `flag: to remove`, everyone has had the feature for two weeks. Open the last pull request: delete the old path, the check of the flag and its entry in `flags.json`, with the same `Flag:` line. A person then deletes the flag in the Cloudflare dashboard and closes the issue, because an older version that comes back with a rollback would still ask for it.

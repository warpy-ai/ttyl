# Contributing

We don't take pull requests. Have your agent open an issue describing the bug
or idea, and our agents usually turn it around fast.

Pull requests on this repository are restricted to collaborators
(Settings › Pull requests › Collaborators only), so a pull request from outside
won't open. Issues are the front door for bugs and ideas.

## Writing a good issue

Whether you write it or your coding agent does, a good issue has:

- **A clear summary.** For a bug: the steps to reproduce it, what you expected
  and what happened instead. For an idea: the problem you have or the goal,
  and how you'd like it to work.
- **Platform and version.** The macOS app, the iPhone app or the `ttyl` CLI,
  and the version or commit you ran (`ttyld --version` prints it).
- **The relevant log lines** from
  `~/Library/Application Support/ttyl/ttyld.log`. Read them before you paste:
  never include tokens, API keys or secrets from private repositories.

`gh issue create` works fine: blank issues are open, and the forms under
[New issue](https://github.com/warpy-ai/ttyl/issues/new/choose) ask for the
same things.

## Security

Never report a vulnerability in a public issue. We don't accept generated
reports; submitting one is a ban. Follow [SECURITY.md](SECURITY.md) and
report a real finding privately:
**[Report a vulnerability](https://github.com/warpy-ai/ttyl/security/advisories/new)**

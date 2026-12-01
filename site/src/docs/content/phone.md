---
title: Phone access
description: Pair your phone over Tailscale to check on your mates and answer their asks while you're away from the Mac.
---

Your mates run on your Mac. Phone access lets a paired device reach the Mac's ttyld over [Tailscale](https://tailscale.com), only for your own Tailscale account. It's **off** until you turn it on.

> [!NOTE]
> The ttyl iPhone app is on its way. Pairing and the phone API described here are in the Mac app today.

## Pair a phone

1. Install Tailscale on the Mac and the phone, signed in to the **same account**.
2. Open **Settings › Phone** (or **Phone…** in the menu bar menu) and tick **Reach this Mac from your phone**.
3. Click **Pair a phone…**. A QR code and an 8-character code appear. Scan the QR, or type the code.

![Settings › Phone showing a pairing QR code and the code K7QM4XRP](/shots/guide/phone-qr.webp)

- A code works once and lasts five minutes; five wrong tries close it. **Cancel** takes it away early.
- The QR holds `ttyl://pair?host=<MagicDNS name>&ip=<tailnet IP>&port=37130&code=<code>&name=<Mac name>`.

## What the phone can do

| Can | Stays on the Mac |
| --- | --- |
| Read mates and their messages | Workspaces, profiles, plugins, integrations, routines |
| Send messages | Creating or archiving mates |
| Answer questions, approvals and merge cards | GitHub sign-in |
| Stop or restart a mate | Phone access itself |
| Send now / remove queued messages | |

![Settings › Phone with one paired iPhone and a Remove button](/shots/guide/phone-paired.webp)

**Remove…** beside a device forgets it and cuts its connection at once.

## How it's locked down

ttyld listens only on the Mac's Tailscale addresses, port **37130**, never on `0.0.0.0` or your local network. It follows Tailscale going up, down or changing address. Every request must pass four checks:

1. It arrived on a Tailscale address (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`).
2. `tailscale whois` says the caller is your own Tailscale account, not a tagged node.
3. It carries the device's `Authorization: Bearer <token>`. ttyld keeps only a SHA-256 of each token.
4. The route is on the phone allowlist above.

```http
POST /v1/pair   {"code": "K7QM4XRP", "name": "My iPhone"}   → {"token": "…"}
```

## Keep the Mac awake

Your Mac has to be awake. ttyl keeps it from idle-sleeping while a mate works, but closing the lid still sleeps it.

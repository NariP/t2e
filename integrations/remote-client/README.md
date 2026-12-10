# Remote client

Use Node.js 24 or newer on the client machine. In the Mac app, open **Remote devices**, enable Tailscale, choose the organization and device access, and create a five-minute code. Each client pairs separately with its own device name. The address must be the private HTTPS address shown on the Mac.

```sh
node integrations/remote-client/cli.mjs pair https://mac.example.ts.net:8443 "Review client"
node integrations/remote-client/cli.mjs status
node integrations/remote-client/cli.mjs threads
node integrations/remote-client/cli.mjs read THREAD
```

Enter the code at the private prompt. Read-only clients can view conversations in the chosen organization. Action-enabled clients can save a draft or submit a request. Supply the text on standard input and reuse the same UUID for retries.

```sh
node integrations/remote-client/cli.mjs request THREAD UUID < question.txt
node integrations/remote-client/cli.mjs result UUID
```

In **Remote devices → External client requests**, the owner reviews the request and adds it to the conversation draft. The owner can edit and send the draft in the normal conversation and publish a reviewed response from the request. An incoming request never starts a paid run by itself.

Duplicate identical requests are accepted. Request records expire after 30 days and each device can keep up to 128 records during that interval. Revoking a device immediately denies future requests.

The default connection file is `~/.config/t2e/remote-client/connection.json`. For a separate organization or test profile, pass `--config PATH` before the command. The client stores its dedicated revocable pairing token in an owner-only file and refuses HTTP, redirects and alternate service domains.

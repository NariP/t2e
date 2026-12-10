# T2E Linux worker

The worker keeps its own task history, recurring schedules and journal event subscriptions on the selected server. The desktop connects through an existing SSH host alias. The SSH account used for the worker must already have the server's verified host key and non-interactive authentication.

## Install on the server

From the repository root on your Linux server, build and install the executable with a current Rust toolchain.

```sh
cargo install --locked --path integrations/worker --root "$HOME/.local"
mkdir -p "$HOME/.config/systemd/user"
install -m 0644 integrations/worker/t2e-worker.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now t2e-worker
```

A systemd user manager configured to run while the user is logged out keeps the worker available between logins. The executable can also run under an existing supervisor using `t2e-worker serve`. The desktop looks for the executable at `~/.local/bin/t2e-worker`. Both the daemon and SSH process use `~/.local/share/t2e-worker` by default. If you change `T2E_WORKER_ROOT`, set the same absolute directory for both processes.

In the desktop app, open **Execution queue**, select the organization, open **Connect a Linux worker** and enter the SSH alias. Choose the worker when saving a one-time job, creating a scheduled routine or enabling journal events. Completed jobs and journal entries appear in **Worker results** for that location.

The worker accepts typed record, schedule, event and account operations. GitHub account lookup uses the credential supplied on the worker for the chosen organization. To connect it, pipe a token from your server's secret manager into `~/.local/bin/t2e-worker connect-github ORGANIZATION_ID`. Use `~/.local/bin/t2e-worker disconnect-github ORGANIZATION_ID` to remove that credential. Refresh the server's results in the desktop app to read its current capabilities.

To stop a routine, cancel its job on its owning location. To stop an event subscription, turn it off on that location. Disconnecting the server in the desktop app removes the local connection while the worker continues its existing schedules. Reconnecting the same organization and SSH alias restores access to those results.

## Local verification

```sh
cargo test --locked --manifest-path integrations/worker/Cargo.toml
```

The tests use temporary SQLite databases, fixture service accounts and a separate local worker process. The SSH boundary in the desktop tests uses a local transport double.

## Register a Compose recipe

On the Linux worker, run `t2e-worker link-compose ORGANIZATION_ID RECIPE /absolute/path/compose.yaml`. The recipe name uses letters, digits, `.`, `_` or `-`; the desktop lists the names registered for that organization. The worker account needs Docker Compose v2 and permission to deploy that project. Install the Deployments add-on and choose **Compose servers**, the organization’s worker and the recipe. Review the service list and configuration digest before confirming. The worker processes the queued deployment after the desktop closes. Choose **Refresh Compose receipt** to read the result. Reopening the panel does not submit another deployment. To remove a binding, run `t2e-worker unlink-compose ORGANIZATION_ID RECIPE`.

## Conversation tasks

Open **Task location** in a project or bot conversation, choose a supported task type, then select the location for this submission. A journal entry uses the message as its text. GitHub account lookup uses the selected worker's credential. The location returns to **This Mac** after the worker accepts the task. The conversation records the location and job ID. **Execution queue → Worker results** shows completed results after reconnecting.

## Installed event add-ons

A screenless add-on can declare a journal event document in one of its manifest scripts.

```json
{"type":"journalEvent","topic":"release","prefix":"Released "}
```

Install the add-on in **Library**, select an organization and open **Event handler**. Enabling it copies the reviewed event declaration and its revision to the selected worker. Send an event on that server by passing the following JSON to `t2e-worker rpc`. Replace the add-on and organization IDs with the installed IDs.

```json
{"kind":"addon","organization":"team","request":{"op":"event","addon":"installed-addon-id","id":"release-7","topic":"release","text":"draft 7"}}
```

The worker stores one entry per event ID. An identical retry returns the prior receipt. A changed payload under that ID is rejected. Disable the handler in the Library panel or in the owning worker's results. Previously recorded entries remain visible.

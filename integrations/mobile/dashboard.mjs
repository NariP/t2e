export function display(panel, kind, data, dispatch) {
  const doc = panel.ownerDocument;
  const list = doc.createElement("ul");
  for (const item of data.items) {
    const row = doc.createElement("li");
    const title = doc.createElement("strong");
    const detail = doc.createElement("p");
    if (kind === "board") {
      title.textContent = item.prompt;
      detail.textContent = [item.project, item.state].filter(Boolean).join(" · ");
    }
    if (kind === "today") {
      title.textContent = item.title;
      detail.textContent = [item.kind, item.done ? "Completed" : "", item.body]
        .filter(Boolean)
        .join(" · ");
    }
    if (kind === "notices") {
      title.textContent = item.title;
      detail.textContent = [item.sender, item.body].filter(Boolean).join(" · ");
    }
    if (kind === "decisions") {
      title.textContent = item.prompt;
      detail.textContent = item.kind === "approval" ? "Approval" : "Question";
    }
    if (kind === "deployments") {
      title.textContent = item.repository;
      detail.textContent = `Run ${item.run} · Environment ${item.environment} · ${item.account} · ${item.commit} · ${item.state}`;
    }
    row.append(title, detail);
    if (kind === "deployments" && data.writable && item.state === "pending") {
      for (const approved of [true, false]) {
        const button = doc.createElement("button");
        button.type = "button";
        button.textContent = approved ? "Approve deployment" : "Decline request";
        button.onclick = () => {
          for (const b of row.querySelectorAll("button")) b.disabled = true;
          Promise.resolve(
            dispatch({ kind: "resolveDeployment", id: item.id, approve: approved }),
          ).finally(() => {
            for (const b of row.querySelectorAll("button")) b.disabled = false;
          });
        };
        row.append(button);
      }
    }
    if (kind === "decisions" && data.writable) {
      const form = doc.createElement("form");
      const label = doc.createElement("label");
      label.textContent = "Answer";
      const input = doc.createElement(item.choices.length ? "select" : "input");
      if (item.choices.length) {
        const blank = doc.createElement("option");
        blank.value = "";
        blank.textContent = "Choose";
        input.append(blank);
        for (const choice of item.choices) {
          const opt = doc.createElement("option");
          opt.value = choice;
          opt.textContent = choice;
          input.append(opt);
        }
      }
      input.required = true;
      label.append(input);
      const submit = doc.createElement("button");
      submit.textContent = "Confirm answer";
      submit.type = "submit";
      form.onsubmit = (event) => {
        event.preventDefault();
        if (input.value.trim())
          dispatch({
            kind: "answer",
            thread: item.thread,
            id: item.id,
            answer: input.value.trim(),
          });
      };
      form.append(label, submit);
      row.append(form);
    }
    if (kind === "notices" && data.writable && item.unread) {
      const read = doc.createElement("button");
      read.type = "button";
      read.textContent = "Mark read";
      read.onclick = () => dispatch({ kind: "markRead", id: item.id });
      row.append(read);
    }
    list.append(row);
  }
  if (!list.children.length) {
    const empty = doc.createElement("p");
    empty.textContent = "No items in this view.";
    panel.replaceChildren(empty);
  } else panel.replaceChildren(list);
}

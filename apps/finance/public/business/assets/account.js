(() => {
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  const dialog = document.querySelector("#editor");
  const form = dialog.querySelector("form");
  const title = form.querySelector("h2");
  const help = form.querySelector("#edit-help");
  const fields = form.querySelector("#edit-fields");
  const error = form.querySelector('[role="alert"]');
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const remove = form.querySelector("#remove-contact");
  const notice = document.querySelector("#account-notice");
  const messages = {
    name: "Display name saved.",
    email: "Sign-in email updated. You’ve been signed out on other devices.",
    password: "Password saved. You’ve been signed out on other devices.",
    "backup-email": "Backup email updated.",
    "backup-phone": "Backup phone number updated.",
  };
  try {
    const saved = sessionStorage.getItem("account-saved");
    sessionStorage.removeItem("account-saved");
    if (Object.hasOwn(messages, saved)) notice.textContent = messages[saved];
  } catch {
    /* Editing works with browser storage disabled. */
  }

  let unlinkForm;
  if (document.querySelector(".social-notice")) {
    const url = new URL(location.href);
    url.searchParams.delete("linked");
    url.searchParams.delete("unlinked");
    history.replaceState(null, "", url);
  }
  for (const social of document.querySelectorAll("#social-accounts form")) {
    social.addEventListener("submit", (event) => {
      const provider = social.dataset.unlink;
      if (!provider) {
        social.querySelector("button").disabled = true;
        return;
      }
      event.preventDefault();
      unlinkForm = social;
      step(
        "Unlink " + provider + "?",
        social.dataset.help,
        "Unlink " + provider,
        "unlink",
      );
      dialog.showModal();
      form.querySelector("#cancel").focus();
    });
  }
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });

  const account = dialog.dataset;
  let setting, ticket, action, busy;
  const enter = (label, options) => {
    const field = document.createElement("label");
    field.textContent = label;
    const input = Object.assign(document.createElement("input"), options);
    field.append(input);
    fields.append(field);
    return input;
  };
  function step(heading, description, button, next) {
    action = next;
    title.textContent = heading;
    help.textContent = description;
    fields.replaceChildren();
    status.textContent = error.textContent = "";
    remove.hidden = true;
    submit.textContent = button;
  }

  function edit(field) {
    setting = field;
    ticket = null;
    notice.textContent = "";
    if (field === "name") {
      step(
        "Edit display name",
        "This name appears on your Finance dashboard. Clear it to use your email address.",
        "Save",
        "profile",
      );
      enter("Display name", {
        name: "displayName",
        value: account.name,
        autocomplete: "nickname",
        maxLength: 80,
      });
    } else if (field === "email") {
      const extra =
        account.password === "Set"
          ? " You’ll set a password for email sign-in. Your connected accounts will stay linked."
          : "";
      step(
        "Change email address",
        "We’ll send a code to " +
          account.email +
          " first, then verify your new email." +
          extra,
        "Send code",
        "email",
      );
      enter("New email address", {
        type: "email",
        name: "email",
        autocomplete: "email",
        maxLength: 254,
        required: true,
      });
    } else if (field === "password") {
      step(
        account.password + " password",
        "We’ll send a six-digit code to " +
          account.email +
          " to verify it’s you.",
        "Send code",
        "password",
      );
    } else {
      const email = field === "backup-email";
      const value = email ? account.backupEmail : account.backupPhone;
      const label = email ? "Backup email" : "Backup phone number";
      step(
        (value ? "Edit " : "Add ") + label.toLowerCase(),
        "",
        "Save",
        "profile",
      );
      enter(label, {
        type: email ? "email" : "tel",
        name: "value",
        value,
        required: true,
        maxLength: email ? 254 : 32,
        autocomplete: email ? "email" : "tel",
      });
      remove.hidden = !value;
    }
    if (!dialog.open) dialog.showModal();
    (fields.querySelector("input") || title).focus();
  }

  function verify(data) {
    const replacement = data.step === "new";
    step(
      replacement ? "Verify your new email" : "Check your email",
      "Enter the six-digit code we sent to " +
        data.email +
        ". It expires in 10 minutes.",
      replacement && account.password === "Change" ? "Change email" : "Verify code",
      "verify",
    );
    const code = enter("Verification code", {
      name: "code",
      inputMode: "numeric",
      pattern: "[0-9]{6}",
      autocomplete: "one-time-code",
      maxLength: 6,
      required: true,
    });
    const resend = document.createElement("button");
    resend.type = "button";
    resend.textContent = "Resend code";
    resend.addEventListener("click", () => send("resend"));
    fields.append(resend);
    code.focus();
  }

  function setPassword(email) {
    step(
      account.password + " password",
      "Use at least 8 characters with uppercase and lowercase letters, a number and a symbol.",
      "Save password",
      "save",
    );
    const username = enter("Email", {
      name: "username",
      autocomplete: "username",
      value: email,
      readOnly: true,
    });
    username.parentElement.hidden = true;
    const options = {
      type: "password",
      autocomplete: "new-password",
      minLength: 8,
      maxLength: 72,
      required: true,
    };
    const password = enter("New password", { ...options, name: "password" });
    const confirm = enter("Confirm new password", {
      ...options,
      name: "confirm",
    });
    const show = enter("Show passwords", { type: "checkbox" });
    show.parentElement.className = "show-passwords";
    show.addEventListener("change", () => {
      password.type = confirm.type = show.checked ? "text" : "password";
    });
    password.focus();
  }

  async function send(command) {
    if (busy) return;
    const values = Object.fromEntries(new FormData(form));
    if (command === "save" && values.password !== values.confirm) {
      error.textContent =
        "The passwords don’t match. Enter the same password twice.";
      form.elements.namedItem("confirm").focus();
      return;
    }
    delete values.confirm;
    delete values.username;
    const profile = command === "profile" || command === "remove";
    const body = profile
      ? command === "remove"
        ? { value: "" }
        : values
      : { ...values, action: command, ticket };
    busy = true;
    form.setAttribute("aria-busy", "true");
    form.querySelectorAll("button").forEach((button) => {
      button.disabled = true;
    });
    error.textContent = "";
    status.textContent =
      command === "resend" || command === "password" || command === "email"
        ? "Sending code…"
        : command === "verify"
          ? "Verifying…"
          : "Saving…";
    try {
      const response = await fetch(
        "/cloud/account/" + (profile ? setting : "credentials"),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
          redirect: "error",
        },
      );
      const data = await response.json();
      if (data.ticket) ticket = data.ticket;
      if (!response.ok) {
        status.textContent = "";
        error.textContent = data.error || "Please try again.";
        if (response.status === 410 || (ticket && response.status >= 409)) {
          submit.textContent = "Start again";
          action = "restart";
          help.textContent = "";
          fields.replaceChildren();
        }
        return;
      }
      if (data.saved) {
        try {
          sessionStorage.setItem("account-saved", data.saved);
        } catch {
          /* A refresh still shows the new values. */
        }
        location.replace("/cloud/account");
      } else if (data.step === "password") {
        setPassword(data.email);
      } else {
        verify(data);
        if (command === "resend")
          status.textContent = "A new code is on its way.";
      }
    } catch {
      status.textContent = "";
      error.textContent =
        "Couldn’t connect. Check your connection and try again.";
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
      form.querySelectorAll("button").forEach((button) => {
        button.disabled = false;
      });
    }
  }

  document
    .querySelectorAll("[data-edit]")
    .forEach((button) =>
      button.addEventListener("click", () => edit(button.dataset.edit)),
    );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (action === "unlink") {
      submit.disabled = true;
      unlinkForm.submit();
    } else if (action === "restart") edit(setting);
    else send(action);
  });
  remove.addEventListener("click", () => send("remove"));
  form.querySelector("#cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    ticket = null;
    fields.replaceChildren();
  });
})();

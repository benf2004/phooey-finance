// Keep conditional browser validation aligned with the server-side rule.
(() => {
  const choice = document.querySelector("#budget-separate");
  const email = document.querySelector('input[name="budgetEmail"]');
  if (!choice || !email) return;
  function sync() {
    email.disabled = !choice.checked;
    email.required = choice.checked;
    email.type = "email";
  }
  choice.addEventListener("change", sync);
  sync();
})();

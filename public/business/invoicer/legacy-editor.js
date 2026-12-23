// Fragments are only visible to the browser. Replace the old bookmark so
// Back returns to the referring page instead of reopening the demo.
function openLegacyEditor() {
  if (location.hash === "#editor") location.replace("demo/");
}
openLegacyEditor();
window.addEventListener("hashchange", openLegacyEditor);

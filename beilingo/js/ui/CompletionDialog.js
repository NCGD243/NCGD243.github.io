export function createCompletionDialog(onClose = () => {}) {
  const dialog = document.createElement("div");
  dialog.className = "dialog-backdrop";
  dialog.innerHTML = `
    <section class="quit-dialog" role="dialog" aria-modal="true" aria-labelledby="poem-complete-title">
      <div class="dialog-emoji" aria-hidden="true">🎉</div>
      <h2 id="poem-complete-title">这首诗的所有题目都做完了！</h2>
      <p class="completion-message">太棒了，所有阶段的学习与练习都已完成。</p>
      <button class="primary-button completion-close" type="button">太棒了</button>
    </section>
  `;
  dialog.querySelector(".completion-close").addEventListener("click", () => {
    dialog.remove();
    onClose();
  });
  return dialog;
}

/**
 * 「绘梦」编辑 Tag 弹窗（支持手动改词 + 一句话让副 AI 帮改 + 立即重画回写原槽位）
 */

import { generateImageWithNovelAI } from '../core/novelai.js';
import { rewritePromptWithAssistant } from '../core/assistant.js';
import { ensureEntryGenParams } from '../core/storage.js';
import { syncHuimengTheme } from './themeSync.js';
import { shieldOverlayElement } from './overlayShield.js';

let activeEditModal = null;

export function closeEditTagModal() {
  if (activeEditModal && activeEditModal.parentNode) {
    activeEditModal.parentNode.removeChild(activeEditModal);
  }
  activeEditModal = null;
}

export function openEditTagModal({
  rawTag = '',
  entry = null,
  messageText = '',
  onUpdated,
  showToast = () => {},
} = {}) {
  closeEditTagModal();

  const initialPrompt = entry?.genParams?.editedTag || rawTag || '';

  if (entry && entry.hasExtParams && !entry.genParams?.editedTag) {
    ensureEntryGenParams(entry)
      .then((gp) => {
        if (gp?.editedTag && activeEditModal === backdrop) {
          const inp = backdrop.querySelector('#hm-edit-prompt');
          if (inp && inp.value === initialPrompt) {
            inp.value = gp.editedTag;
          }
        }
      })
      .catch(() => {});
  }

  const backdrop = document.createElement('div');
  backdrop.className = 'hm-modal-backdrop';
  backdrop.innerHTML = `
    <div class="hm-modal-card" role="dialog" aria-modal="true" aria-label="编辑提示词">
      <div class="hm-modal-head">
        <h3 class="hm-modal-title">编辑画面提示词（Tag）</h3>
        <button type="button" class="hm-icon-btn" data-act="close" title="关闭">✕</button>
      </div>
      <div class="hm-modal-body">
        <div class="hm-field">
          <div class="hm-label">当前画面提示词</div>
          <textarea class="hm-textarea hm-mono" id="hm-edit-prompt" rows="5" placeholder="输入英文画面标签，如：1girl, smiling, sunset..."></textarea>
          <div class="hm-hint">修改后点击「立即重画」，新图会自动存进这张图的历史版本里，可随时翻回原图。</div>
        </div>

        <div class="hm-field">
          <div class="hm-label">用一句话让副 AI 帮改（选填）</div>
          <div class="hm-row">
            <input type="text" class="hm-input" id="hm-edit-ai-instr" placeholder="如：把衣服换成白色睡衣，背景改成雨夜窗边" />
            <button type="button" class="hm-btn" id="hm-edit-ai-btn">AI 改词</button>
          </div>
          <div class="hm-hint">需先在「副 AI」页填好接口与模型；不填也可直接手改上方英文标签。</div>
        </div>
      </div>
      <div class="hm-modal-foot">
        <button type="button" class="hm-btn" data-act="close">取消</button>
        <button type="button" class="hm-btn hm-btn-primary" id="hm-edit-regen-btn">立即重画</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  shieldOverlayElement(backdrop, { autoFocus: false });
  syncHuimengTheme(backdrop);
  activeEditModal = backdrop;

  const promptEl = backdrop.querySelector('#hm-edit-prompt');
  const aiInstrEl = backdrop.querySelector('#hm-edit-ai-instr');
  const aiBtn = backdrop.querySelector('#hm-edit-ai-btn');
  const regenBtn = backdrop.querySelector('#hm-edit-regen-btn');

  promptEl.value = initialPrompt;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-act="close"]')) {
      closeEditTagModal();
    }
  });

  aiBtn.addEventListener('click', async () => {
    const instr = aiInstrEl.value.trim();
    if (!instr) {
      showToast('请先写一句你想怎么改画面', 'error');
      aiInstrEl.focus();
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = '改词中...';
    try {
      const updated = await rewritePromptWithAssistant(promptEl.value, instr);
      promptEl.value = updated;
      aiInstrEl.value = '';
      showToast('副 AI 已改好提示词，可检查后点「立即重画」', 'success');
    } catch (err) {
      showToast(err?.message || '副 AI 改词失败', 'error');
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'AI 改词';
    }
  });

  regenBtn.addEventListener('click', async () => {
    const nextPrompt = promptEl.value.trim();
    if (!nextPrompt) {
      showToast('提示词不能为空', 'error');
      promptEl.focus();
      return;
    }
    regenBtn.disabled = true;
    regenBtn.textContent = '正在重画...';
    try {
      const res = await generateImageWithNovelAI(rawTag || nextPrompt, {
        promptOverride: nextPrompt,
        cacheKeyTag: rawTag || nextPrompt,
        messageText,
      });
      if (typeof onUpdated === 'function') {
        await onUpdated(res);
      }
      showToast(`重画完成（耗时 ${res.durationSec} 秒）`, 'success');
      closeEditTagModal();
    } catch (err) {
      showToast(err?.message || '重画失败', 'error');
      regenBtn.disabled = false;
      regenBtn.textContent = '立即重画';
    }
  });
}

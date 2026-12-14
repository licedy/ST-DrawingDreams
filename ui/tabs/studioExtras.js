/**
 * 「绘梦」画室扩展区 UI：场景自动换画风（触发器） + 参考图工坊（画风 Vibe / 人物长相参考）
 */

import { getConfig, saveConfig, getActiveNaiProfile } from '../../core/config.js';
import { createTriggerRule } from '../../core/triggers.js';
import {
  saveConfigImage,
  getConfigImage,
  deleteConfigImage,
  encodeVibeWithNovelAI,
  getVibeEncodingKeyForModel,
} from '../../core/references.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

let refSubTab = 'vibe'; // vibe | charRef

export function renderStudioExtras(containerEl, { showToast = () => {} } = {}) {
  const cfg = getConfig();
  const trigCfg = cfg.triggers || (cfg.triggers = { enabled: false, rules: [] });
  const refCfg = cfg.references || (cfg.references = { vibeEnabled: false, normalizeStrength: true, vibes: [], charRefEnabled: false, charRefs: [] });
  const styleNames = Object.keys(cfg.styles.presets || {});
  const activeProfile = getActiveNaiProfile(cfg);
  const currentEncKey = getVibeEncodingKeyForModel(activeProfile.model);
  const charsWithRef = (cfg.characters?.items || []).filter((c) => c && c.refImageId);

  containerEl.innerHTML = `
    <!-- 场景自动换画风（触发器） -->
    <section class="hm-section">
      <div class="hm-section-head">
        <h3 class="hm-section-title">场景自动换画风（触发器）</h3>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-tr-add">+ 加一条规则</button>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-tr-enabled">启用自动换画风</label>
          <span class="hm-toggle-desc">提示词命中关键词时，自动切到对应画风或补加光影/负面词</span>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-tr-enabled" ${trigCfg.enabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px;" id="hm-tr-list">
        ${
          (trigCfg.rules || []).length === 0
            ? `<div class="hm-notice">还没有规则。比如设置：当提示词里出现 <code>night|雨夜</code> 时 → 切换画风预设「暗夜电影感」。</div>`
            : trigCfg.rules
                .map((r, idx) => {
                  const isSwitch = r.action === 'switch_style';
                  return `
                  <div class="hm-rule-card" data-tidx="${idx}">
                    <div class="hm-rule-line">
                      <span>当提示词出现</span>
                      <input class="hm-input hm-tr-kw" style="flex:1;min-width:110px;min-height:32px;" value="${escapeHtml(r.keyword)}" placeholder="关键词（多个用 | 隔开）" />
                      <span>时</span>
                    </div>
                    <div class="hm-rule-line">
                      <span>执行</span>
                      <select class="hm-select hm-tr-act" style="width:132px;min-height:32px;">
                        <option value="switch_style"${r.action === 'switch_style' ? ' selected' : ''}>切换画风预设</option>
                        <option value="append_pos"${r.action === 'append_pos' ? ' selected' : ''}>追加正面词</option>
                        <option value="append_end"${r.action === 'append_end' ? ' selected' : ''}>追加后置词</option>
                        <option value="append_neg"${r.action === 'append_neg' ? ' selected' : ''}>追加负面词</option>
                      </select>
                      ${
                        isSwitch
                          ? `<select class="hm-select hm-tr-val" style="flex:1;min-width:110px;min-height:32px;">
                               <option value="">-- 选画风 --</option>
                               ${styleNames
                                 .map((s) => `<option value="${escapeHtml(s)}"${r.value === s ? ' selected' : ''}>${escapeHtml(s)}</option>`)
                                 .join('')}
                             </select>`
                          : `<input class="hm-input hm-tr-val" style="flex:1;min-width:120px;min-height:32px;" value="${escapeHtml(r.value)}" placeholder="输入要追加的英文词" />`
                      }
                    </div>
                    <div class="hm-rule-line" style="justify-content:space-between;">
                      <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                        <input type="checkbox" class="hm-tr-rm" ${r.removeKeyword ? 'checked' : ''} />
                        <span>命中后顺手删掉这个暗号词</span>
                      </label>
                      <button type="button" class="hm-btn hm-btn-sm hm-btn-danger hm-tr-del">删除</button>
                    </div>
                  </div>`;
                })
                .join('')
        }
      </div>
    </section>

    <!-- 参考图工坊（Vibe + 人物长相参考） -->
    <section class="hm-section">
      <div class="hm-section-head">
        <h3 class="hm-section-title">参考图工坊</h3>
      </div>

      <div class="hm-seg" id="hm-ref-tabs" style="margin-bottom:12px;">
        <button type="button" class="hm-seg-btn${refSubTab === 'vibe' ? ' is-active' : ''}" data-sub="vibe">画风参考（Vibe）</button>
        <button type="button" class="hm-seg-btn${refSubTab === 'charRef' ? ' is-active' : ''}" data-sub="charRef">人物长相参考（V4.5/V5）</button>
      </div>

      ${
        refSubTab === 'vibe'
          ? `
        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-vibe-enabled">启用画风参考（Vibe Transfer）</label>
            <span class="hm-toggle-desc">上传喜欢的成品图，让新图学习它的笔触、色调与质感</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-vibe-enabled" ${refCfg.vibeEnabled ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-vibe-norm">多张参考图自动平衡权重</label>
            <span class="hm-toggle-desc">开启后多张画风图强度会自动归一化，避免画面过拟合</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-vibe-norm" ${refCfg.normalizeStrength !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <div class="hm-btn-group" style="margin:10px 0;">
          <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-vibe-upload">+ 上传画风参考图</button>
          <input type="file" id="hm-vibe-file" accept="image/*" style="display:none;" />
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;" id="hm-vibe-list">
          ${
            (refCfg.vibes || []).length === 0
              ? `<div class="hm-notice">暂无画风参考图。上传后可点「立即编码 Vibe」预缓存，出图时无需重复消耗编码点数。</div>`
              : refCfg.vibes
                  .map((v, i) => {
                    const encoded = Boolean(v.encodings && v.encodings[currentEncKey]);
                    return `
                    <div class="hm-ref-card" data-vidx="${i}">
                      <div class="hm-ref-thumb" data-ref-thumb="${escapeHtml(v.imageId)}">加载中</div>
                      <div class="hm-ref-body">
                        <div class="hm-rule-line" style="justify-content:space-between;">
                          <label style="display:inline-flex;align-items:center;gap:5px;font-weight:500;color:var(--hm-text);">
                            <input type="checkbox" class="hm-vb-en" ${v.enabled !== false ? 'checked' : ''} />
                            <span>${escapeHtml(v.name || `画风图 ${i + 1}`)}</span>
                          </label>
                          <button type="button" class="hm-rep-del hm-vb-del" title="删除">×</button>
                        </div>
                        <div class="hm-slider-row">
                          <span>参考强度</span>
                          <input type="range" class="hm-vb-str" min="0.05" max="1" step="0.05" value="${v.strength ?? 0.6}" />
                          <span class="hm-vb-str-val">${Number(v.strength ?? 0.6).toFixed(2)}</span>
                        </div>
                        <div class="hm-slider-row">
                          <span>提取信息</span>
                          <input type="range" class="hm-vb-info" min="0.05" max="1" step="0.05" value="${v.infoExtracted ?? 1}" />
                          <span class="hm-vb-info-val">${Number(v.infoExtracted ?? 1).toFixed(2)}</span>
                        </div>
                        <div class="hm-btn-group">
                          <button type="button" class="hm-btn hm-btn-sm hm-vb-encode">${encoded ? '已为当前模型编码 · 重编' : '立即编码 Vibe'}</button>
                        </div>
                      </div>
                    </div>`;
                  })
                  .join('')
          }
        </div>
      `
          : `
        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-cref-enabled">启用人物长相参考（NAI v4.5 / v5）</label>
            <span class="hm-toggle-desc">上传角色立绘锁住五官与发型（V5 省流档不支持）</span>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-cref-enabled" ${refCfg.charRefEnabled ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <div class="hm-btn-group" style="margin:10px 0;">
          <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-cref-upload">+ 上传人物参考图</button>
          <input type="file" id="hm-cref-file" accept="image/*" style="display:none;" />
          ${
            charsWithRef.length > 0
              ? `<select class="hm-select" id="hm-cref-from-char" style="width:auto;min-height:32px;font-size:12px;">
                   <option value="">+ 从角色库一键引用</option>
                   ${charsWithRef
                     .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
                     .join('')}
                 </select>`
              : ''
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;" id="hm-cref-list">
          ${
            (refCfg.charRefs || []).length === 0
              ? `<div class="hm-notice">暂无常驻人物参考图。也可以在「角色」页给角色绑图并勾选自动关联，画到 TA 时自动生效。</div>`
              : refCfg.charRefs
                  .map(
                    (c, i) => `
                  <div class="hm-ref-card" data-cidx="${i}">
                    <div class="hm-ref-thumb" data-ref-thumb="${escapeHtml(c.imageId)}">加载中</div>
                    <div class="hm-ref-body">
                      <div class="hm-rule-line" style="justify-content:space-between;">
                        <label style="display:inline-flex;align-items:center;gap:5px;font-weight:500;color:var(--hm-text);">
                          <input type="checkbox" class="hm-cr-en" ${c.enabled !== false ? 'checked' : ''} />
                          <span>${escapeHtml(c.name || `参考图 ${i + 1}`)}</span>
                        </label>
                        <button type="button" class="hm-rep-del hm-cr-del" title="删除">×</button>
                      </div>
                      <div class="hm-rule-line">
                        <select class="hm-select hm-cr-type" style="flex:1;min-height:30px;font-size:12px;">
                          <option value="character"${c.type === 'character' ? ' selected' : ''}>仅锁人物长相</option>
                          <option value="character_style"${c.type === 'character_style' ? ' selected' : ''}>人物 + 画风一起锁</option>
                          <option value="style"${c.type === 'style' ? ' selected' : ''}>仅锁画风</option>
                          <option value="costume"${c.type === 'costume' ? ' selected' : ''}>仅锁服装</option>
                        </select>
                        <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;">
                          <input type="checkbox" class="hm-cr-outfit" ${c.preferSameOutfit ? 'checked' : ''} />
                          <span>保持同款服装</span>
                        </label>
                      </div>
                      <div class="hm-slider-row">
                        <span>锁定强度</span>
                        <input type="range" class="hm-cr-str" min="0.1" max="1" step="0.05" value="${c.strength ?? 0.8}" />
                        <span class="hm-cr-str-val">${Number(c.strength ?? 0.8).toFixed(2)}</span>
                      </div>
                    </div>
                  </div>`
                  )
                  .join('')
          }
        </div>
      `
      }
    </section>
  `;

  // 异步加载所有参考图缩略图
  containerEl.querySelectorAll('[data-ref-thumb]').forEach((box) => {
    const id = box.dataset.refThumb;
    getConfigImage(id)
      .then((url) => {
        if (url) box.innerHTML = `<img src="${escapeHtml(url)}" alt="参考图" />`;
        else box.textContent = '图已丢失';
      })
      .catch(() => {
        box.textContent = '读取失败';
      });
  });

  // ---------- 触发器事件 ----------
  containerEl.querySelector('#hm-tr-enabled').addEventListener('change', (e) => {
    trigCfg.enabled = e.target.checked;
    saveConfig('triggers');
  });
  containerEl.querySelector('#hm-tr-add').addEventListener('click', () => {
    if (!Array.isArray(trigCfg.rules)) trigCfg.rules = [];
    trigCfg.rules.push(createTriggerRule({ value: styleNames[0] || '' }));
    trigCfg.enabled = true;
    saveConfig('triggers');
    renderStudioExtras(containerEl, { showToast });
  });
  containerEl.querySelectorAll('[data-tidx]').forEach((card) => {
    const idx = Number(card.dataset.tidx);
    const rule = trigCfg.rules[idx];
    if (!rule) return;

    card.querySelector('.hm-tr-kw').addEventListener('change', (e) => {
      rule.keyword = e.target.value.trim();
      saveConfig('triggers');
    });
    card.querySelector('.hm-tr-act').addEventListener('change', (e) => {
      rule.action = e.target.value;
      if (rule.action === 'switch_style' && !styleNames.includes(rule.value)) {
        rule.value = styleNames[0] || '';
      }
      saveConfig('triggers');
      renderStudioExtras(containerEl, { showToast });
    });
    card.querySelector('.hm-tr-val').addEventListener('change', (e) => {
      rule.value = e.target.value.trim();
      saveConfig('triggers');
    });
    card.querySelector('.hm-tr-rm').addEventListener('change', (e) => {
      rule.removeKeyword = e.target.checked;
      saveConfig('triggers');
    });
    card.querySelector('.hm-tr-del').addEventListener('click', () => {
      trigCfg.rules.splice(idx, 1);
      saveConfig('triggers');
      renderStudioExtras(containerEl, { showToast });
    });
  });

  // ---------- 参考图工坊子页签切换 ----------
  containerEl.querySelectorAll('#hm-ref-tabs .hm-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      refSubTab = btn.dataset.sub;
      renderStudioExtras(containerEl, { showToast });
    });
  });

  // ---------- Vibe 事件 ----------
  if (refSubTab === 'vibe') {
    containerEl.querySelector('#hm-vibe-enabled').addEventListener('change', (e) => {
      refCfg.vibeEnabled = e.target.checked;
      saveConfig('references');
    });
    containerEl.querySelector('#hm-vibe-norm').addEventListener('change', (e) => {
      refCfg.normalizeStrength = e.target.checked;
      saveConfig('references');
    });
    const vibeFile = containerEl.querySelector('#hm-vibe-file');
    containerEl.querySelector('#hm-vibe-upload').addEventListener('click', () => vibeFile.click());
    vibeFile.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const imageId = await saveConfigImage(dataUrl);
        if (!Array.isArray(refCfg.vibes)) refCfg.vibes = [];
        refCfg.vibes.push({
          id: `vibe_${Date.now()}`,
          name: file.name.replace(/\.[^.]+$/, '').slice(0, 18) || '画风参考',
          imageId,
          enabled: true,
          strength: 0.6,
          infoExtracted: 1.0,
          encodings: {},
        });
        refCfg.vibeEnabled = true;
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast('已添加画风参考图', 'success');
      } catch (err) {
        showToast(err?.message || '上传失败', 'error');
      } finally {
        vibeFile.value = '';
      }
    });

    containerEl.querySelectorAll('[data-vidx]').forEach((card) => {
      const idx = Number(card.dataset.vidx);
      const item = refCfg.vibes[idx];
      if (!item) return;

      card.querySelector('.hm-vb-en').addEventListener('change', (e) => {
        item.enabled = e.target.checked;
        saveConfig('references');
      });
      card.querySelector('.hm-vb-str').addEventListener('input', (e) => {
        item.strength = Number(e.target.value);
        card.querySelector('.hm-vb-str-val').textContent = item.strength.toFixed(2);
        saveConfig('references');
      });
      card.querySelector('.hm-vb-info').addEventListener('input', (e) => {
        item.infoExtracted = Number(e.target.value);
        card.querySelector('.hm-vb-info-val').textContent = item.infoExtracted.toFixed(2);
        saveConfig('references');
      });
      card.querySelector('.hm-vb-encode').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '编码中...';
        try {
          const encoded = await encodeVibeWithNovelAI({
            imageId: item.imageId,
            model: activeProfile.model,
            infoExtracted: item.infoExtracted ?? 1,
            cfg,
          });
          if (!item.encodings) item.encodings = {};
          item.encodings[encoded.encodingKey] = encoded.vibeDataId;
          saveConfig('references', true);
          showToast(`已成功编码并缓存（${encoded.encodingKey}）`, 'success');
        } catch (err) {
          showToast(err?.message || 'Vibe 编码失败', 'error');
        } finally {
          renderStudioExtras(containerEl, { showToast });
        }
      });
      card.querySelector('.hm-vb-del').addEventListener('click', async () => {
        await deleteConfigImage(item.imageId);
        refCfg.vibes.splice(idx, 1);
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
      });
    });
  } else {
    // ---------- 人物长相参考事件 ----------
    containerEl.querySelector('#hm-cref-enabled').addEventListener('change', (e) => {
      refCfg.charRefEnabled = e.target.checked;
      saveConfig('references');
    });
    const crefFile = containerEl.querySelector('#hm-cref-file');
    containerEl.querySelector('#hm-cref-upload').addEventListener('click', () => crefFile.click());
    crefFile.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const imageId = await saveConfigImage(dataUrl);
        if (!Array.isArray(refCfg.charRefs)) refCfg.charRefs = [];
        refCfg.charRefs.push({
          id: `cref_${Date.now()}`,
          name: file.name.replace(/\.[^.]+$/, '').slice(0, 18) || '人物参考',
          imageId,
          enabled: true,
          type: 'character',
          preferSameOutfit: false,
          strength: 0.8,
        });
        refCfg.charRefEnabled = true;
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast('已添加人物长相参考图', 'success');
      } catch (err) {
        showToast(err?.message || '上传失败', 'error');
      } finally {
        crefFile.value = '';
      }
    });

    containerEl.querySelector('#hm-cref-from-char')?.addEventListener('change', (e) => {
      const charId = e.target.value;
      if (!charId) return;
      const ch = charsWithRef.find((c) => c.id === charId);
      if (ch && ch.refImageId) {
        if (!Array.isArray(refCfg.charRefs)) refCfg.charRefs = [];
        refCfg.charRefs.push({
          id: `cref_${Date.now()}`,
          name: `${ch.name}（来自角色库）`,
          imageId: ch.refImageId,
          enabled: true,
          type: 'character',
          preferSameOutfit: false,
          strength: 0.8,
          fromCharacter: true,
        });
        refCfg.charRefEnabled = true;
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast(`已引用「${ch.name}」的立绘作为参考图`, 'success');
      }
    });

    containerEl.querySelectorAll('[data-cidx]').forEach((card) => {
      const idx = Number(card.dataset.cidx);
      const item = refCfg.charRefs[idx];
      if (!item) return;

      card.querySelector('.hm-cr-en').addEventListener('change', (e) => {
        item.enabled = e.target.checked;
        saveConfig('references');
      });
      card.querySelector('.hm-cr-type').addEventListener('change', (e) => {
        item.type = e.target.value;
        saveConfig('references');
      });
      card.querySelector('.hm-cr-outfit').addEventListener('change', (e) => {
        item.preferSameOutfit = e.target.checked;
        saveConfig('references');
      });
      card.querySelector('.hm-cr-str').addEventListener('input', (e) => {
        item.strength = Number(e.target.value);
        card.querySelector('.hm-cr-str-val').textContent = item.strength.toFixed(2);
        saveConfig('references');
      });
      card.querySelector('.hm-cr-del').addEventListener('click', async () => {
        if (!item.fromCharacter) {
          await deleteConfigImage(item.imageId);
        }
        refCfg.charRefs.splice(idx, 1);
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
      });
    });
  }
}

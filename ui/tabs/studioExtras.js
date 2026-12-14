/**
 * 「绘梦」画室扩展区 UI：场景自动换画风（触发器） + 参考图工坊（画风 Vibe / 人物长相参考）
 * - 支持直接上传 .naiv4vibe / .naiv4vibebundle / .json 文件、导出 .naiv4vibe 文件
 * - 支持上传图片调用 NovelAI 编码 Vibe
 * - 支持一键从旧版 st-chatu8 继承 Vibe 预设与组合
 */

import { getConfig, saveConfig, getActiveNaiProfile, getLegacyChatu8Settings } from '../../core/config.js';
import { createTriggerRule } from '../../core/triggers.js';
import {
  saveConfigImage,
  getConfigImage,
  deleteConfigImage,
  encodeVibeWithNovelAI,
  getVibeEncodingKeyForModel,
  formatVibeEncodingKeyLabel,
  importVibeFileText,
  exportVibeItemAsFile,
  importLegacyVibes,
  resolveVibeItemThumbnail,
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

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取 Vibe 文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

function countLegacyVibes(legacy) {
  if (!legacy || typeof legacy !== 'object') return 0;
  const presetsCount = legacy.vibePresets && typeof legacy.vibePresets === 'object'
    ? Object.keys(legacy.vibePresets).length
    : 0;
  let groupsCount = 0;
  if (legacy.vibeGroups && typeof legacy.vibeGroups === 'object') {
    for (const grp of Object.values(legacy.vibeGroups)) {
      if (grp && Array.isArray(grp.vibes)) groupsCount += grp.vibes.length;
    }
  }
  return Math.max(presetsCount, groupsCount);
}

let refSubTab = 'vibe'; // vibe | charRef

export function renderStudioExtras(containerEl, { showToast = () => {} } = {}) {
  const cfg = getConfig();
  const trigCfg = cfg.triggers || (cfg.triggers = { enabled: false, rules: [] });
  const refCfg =
    cfg.references ||
    (cfg.references = {
      vibeEnabled: false,
      normalizeStrength: true,
      vibes: [],
      charRefEnabled: false,
      charRefs: [],
    });
  const styleNames = Object.keys(cfg.styles.presets || {});
  const activeProfile = getActiveNaiProfile(cfg);
  const currentEncKey = getVibeEncodingKeyForModel(activeProfile.model);
  const charsWithRef = (cfg.characters?.items || []).filter((c) => c && c.refImageId);
  const legacy = getLegacyChatu8Settings();
  const legacyVibeCount = countLegacyVibes(legacy);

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
            <span class="hm-toggle-desc">支持直接导入 .naiv4vibe / .naiv4vibebundle 文件，或上传图片在线编码</span>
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
          <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-vibe-file-btn">+ 上传 .naiv4vibe 文件</button>
          <input type="file" id="hm-vibe-naiv4-input" accept=".naiv4vibe,.naiv4vibebundle,.json,application/json" multiple style="display:none;" />
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-upload">+ 上传图片生成 Vibe</button>
          <input type="file" id="hm-vibe-file" accept="image/*" style="display:none;" />
          ${
            legacyVibeCount > 0
              ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-inherit-legacy">从旧版继承 Vibe（${legacyVibeCount}）</button>`
              : ''
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;" id="hm-vibe-list">
          ${
            (refCfg.vibes || []).length === 0
              ? `<div class="hm-notice">暂无画风 Vibe。可直接导入 NovelAI 的 <code>.naiv4vibe</code> / <code>.naiv4vibebundle</code> 文件，或上传原图编码，也可从旧版 st-chatu8 一键继承。</div>`
              : refCfg.vibes
                  .map((v, i) => {
                    const avail = Array.isArray(v.availableModels) && v.availableModels.length > 0
                      ? v.availableModels
                      : Object.keys(v.encodings || {});
                    const encoded = Boolean(
                      (v.encodings && v.encodings[currentEncKey]) ||
                      avail.includes(currentEncKey)
                    );
                    const hasAnyEncoding = Boolean(v.vibeDataId || avail.length > 0);
                    const modelBadges = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join(' / ');
                    const sourceTag = v.source === 'legacy' ? '旧版继承' : v.source === 'vibe-file' ? 'Vibe 文件' : '图片编码';
                    return `
                    <div class="hm-ref-card" data-vidx="${i}">
                      <div class="hm-ref-thumb" data-vibe-thumb-idx="${i}">Vibe</div>
                      <div class="hm-ref-body">
                        <div class="hm-rule-line" style="justify-content:space-between;">
                          <label style="display:inline-flex;align-items:center;gap:5px;font-weight:500;color:var(--hm-text);min-width:0;flex:1;">
                            <input type="checkbox" class="hm-vb-en" ${v.enabled !== false ? 'checked' : ''} />
                            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(v.name || `画风图 ${i + 1}`)}</span>
                          </label>
                          <button type="button" class="hm-rep-del hm-vb-del" title="删除">×</button>
                        </div>
                        <div class="hm-hint" style="margin:0;">
                          来源：${sourceTag}${modelBadges ? ` · 含编码：${escapeHtml(modelBadges)}` : ' · 未编码'}
                        </div>
                        <div class="hm-slider-row">
                          <span>参考强度</span>
                          <input type="range" class="hm-vb-str" min="0.05" max="1" step="0.05" value="${v.strength ?? 0.6}" />
                          <span class="hm-vb-str-val">${Number(v.strength ?? 0.6).toFixed(2)}</span>
                        </div>
                        ${
                          v.imageId
                            ? `<div class="hm-slider-row">
                                 <span>提取信息</span>
                                 <input type="range" class="hm-vb-info" min="0.05" max="1" step="0.05" value="${v.infoExtracted ?? 1}" />
                                 <span class="hm-vb-info-val">${Number(v.infoExtracted ?? 1).toFixed(2)}</span>
                               </div>`
                            : ''
                        }
                        <div class="hm-btn-group">
                          ${
                            v.imageId
                              ? `<button type="button" class="hm-btn hm-btn-sm hm-vb-encode">${encoded ? '已适配当前模型 · 重编' : `编码为 ${formatVibeEncodingKeyLabel(currentEncKey)}`}</button>`
                              : `<span class="hm-hint" style="align-self:center;">${encoded ? `已就绪（${formatVibeEncodingKeyLabel(currentEncKey)}）` : `需切换到匹配的模型使用`}</span>`
                          }
                          ${
                            hasAnyEncoding
                              ? `<button type="button" class="hm-btn hm-btn-sm hm-vb-export">导出 .naiv4vibe</button>`
                              : ''
                          }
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

  // 异步加载 Vibe 缩略图（兼容图片原图、.naiv4vibe 内嵌预览图与旧版缓存）
  containerEl.querySelectorAll('[data-vibe-thumb-idx]').forEach((box) => {
    const idx = Number(box.dataset.vibeThumbIdx);
    const item = refCfg.vibes[idx];
    if (!item) return;
    resolveVibeItemThumbnail(item)
      .then((url) => {
        if (url) box.innerHTML = `<img src="${escapeHtml(url)}" alt="Vibe 预览" />`;
        else box.textContent = 'Vibe';
      })
      .catch(() => {
        box.textContent = 'Vibe';
      });
  });

  // 异步加载人物参考图缩略图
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

    // 上传 .naiv4vibe / .naiv4vibebundle / .json 文件（支持一次多选）
    const naiv4Input = containerEl.querySelector('#hm-vibe-naiv4-input');
    containerEl.querySelector('#hm-vibe-file-btn').addEventListener('click', () => naiv4Input.click());
    naiv4Input.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      let totalAdded = 0;
      const errs = [];
      try {
        if (!Array.isArray(refCfg.vibes)) refCfg.vibes = [];
        for (const file of files) {
          try {
            const text = await readFileAsText(file);
            const items = await importVibeFileText(text, file.name);
            refCfg.vibes.push(...items);
            totalAdded += items.length;
          } catch (err) {
            errs.push(`${file.name}：${err?.message || '解析失败'}`);
          }
        }
        if (totalAdded > 0) {
          refCfg.vibeEnabled = true;
          saveConfig('references', true);
          renderStudioExtras(containerEl, { showToast });
          showToast(`已成功导入 ${totalAdded} 个 Vibe 文件`, 'success');
        }
        if (errs.length > 0) {
          showToast(errs[0], 'error');
        }
      } finally {
        naiv4Input.value = '';
      }
    });

    // 上传普通图片生成 Vibe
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
          name: file.name.replace(/\.[^.]+$/, '').slice(0, 22) || '画风参考',
          imageId,
          vibeDataId: '',
          enabled: true,
          strength: 0.6,
          infoExtracted: 1.0,
          encodings: {},
          availableModels: [],
          source: 'image',
        });
        refCfg.vibeEnabled = true;
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast('已添加画风参考图，可点「编码」预缓存或直接出图', 'success');
      } catch (err) {
        showToast(err?.message || '上传失败', 'error');
      } finally {
        vibeFile.value = '';
      }
    });

    // 从旧版 st-chatu8 一键继承 Vibe
    containerEl.querySelector('#hm-vibe-inherit-legacy')?.addEventListener('click', () => {
      const latestLegacy = getLegacyChatu8Settings();
      const res = importLegacyVibes(latestLegacy, cfg);
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
      if (res.importedCount > 0) {
        showToast(`已从旧版继承 ${res.importedCount} 条 Vibe 画风参考`, 'success');
      } else {
        showToast('旧版 Vibe 已全部继承过了，没有新增项');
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
      card.querySelector('.hm-vb-info')?.addEventListener('input', (e) => {
        item.infoExtracted = Number(e.target.value);
        const valEl = card.querySelector('.hm-vb-info-val');
        if (valEl) valEl.textContent = item.infoExtracted.toFixed(2);
        saveConfig('references');
      });
      card.querySelector('.hm-vb-encode')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '编码中...';
        try {
          const encoded = await encodeVibeWithNovelAI({
            imageId: item.imageId,
            model: activeProfile.model,
            infoExtracted: item.infoExtracted ?? 1,
            name: item.name || '',
            existingVibeDataId: item.vibeDataId || '',
            cfg,
          });
          if (!item.encodings) item.encodings = {};
          item.encodings[encoded.encodingKey] = encoded.vibeDataId;
          item.vibeDataId = encoded.vibeDataId;
          item.availableModels = encoded.availableModels;
          saveConfig('references', true);
          showToast(`已成功编码并缓存（${formatVibeEncodingKeyLabel(encoded.encodingKey)}）`, 'success');
        } catch (err) {
          showToast(err?.message || 'Vibe 编码失败', 'error');
        } finally {
          renderStudioExtras(containerEl, { showToast });
        }
      });
      card.querySelector('.hm-vb-export')?.addEventListener('click', async () => {
        try {
          await exportVibeItemAsFile(item);
          showToast('已导出 .naiv4vibe 文件', 'success');
        } catch (err) {
          showToast(err?.message || '导出失败', 'error');
        }
      });
      card.querySelector('.hm-vb-del').addEventListener('click', async () => {
        // 来自旧版继承的数据不删 chatu8_config_images，避免影响旧版插件
        if (item.source !== 'legacy') {
          if (item.imageId) await deleteConfigImage(item.imageId);
          if (item.vibeDataId) await deleteConfigImage(item.vibeDataId);
        }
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

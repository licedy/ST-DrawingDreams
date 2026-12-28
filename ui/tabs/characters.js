/**
 * 「绘梦」Page 5：角色与换装（单页整合角色卡片 + 专属衣柜 + 三重触发 + 角色立绘参考图绑定）
 */

import {
  getConfig,
  saveConfig,
  getLegacyChatu8Settings,
  isPresetDirty,
  commitPresetSnapshot,
  syncPresetBaselineOnly,
  revertPresetDraft,
  deletePresetBaseline,
  syncPresetAssetFieldToBaseline,
  refreshAllPresetBaselines,
} from '../../core/config.js';
import {
  NO_OUTFIT_LOCK_ID,
  createCharacterItem,
  getActiveOutfit,
  buildInlinePromptRulesCopy,
  importLegacyCharacters,
} from '../../core/characters.js';
import { saveConfigImage, getConfigImage, peekConfigImageSync, deleteConfigImage } from '../../core/references.js';
import { renderHelpBtn } from '../helpTip.js';
import { bindCollapsibleSections } from '../collapsible.js';
import { preserveScrollOnRender } from '../dropdownMemory.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeCssEsc(s) {
  const str = String(s ?? '');
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(str)
    : str.replace(/["\\]/g, '\\$&');
}

function isCharactersTabActive(containerEl) {
  if (!containerEl || !containerEl.isConnected) return false;
  const active = containerEl.dataset?.hmActiveTab;
  return !active || active === 'characters';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

let expandedCharId = null;

export function renderCharactersTab(containerEl, { showToast = () => {} } = {}) {
  const scrollKey = containerEl?.dataset?.hmActiveTab === 'characters' ? 'panel_tab:characters' : '';
  return preserveScrollOnRender(
    containerEl,
    () => {
  const cfg = getConfig();
  const cCfg = cfg.characters;
  const items = Array.isArray(cCfg.items) ? cCfg.items : [];
  const legacy = getLegacyChatu8Settings();

  containerEl.innerHTML = `
    <div class="hm-page-head">
      <h2 class="hm-page-title">角色与换装</h2>
      <p class="hm-page-desc">同层与非同层共用：用 <code>$角色名$</code> 或 <code>$角色名|兜底外貌$</code> 精准替换固定发型/外貌，默认不锁定衣服，保留正文里的衣着首饰。</p>
    </div>

    <section class="hm-section" data-sec-id="chars_switches" data-sec-summary="${cCfg.enabled ? '已启用' : '已关闭'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          触发开关与防污染规则
          ${renderHelpBtn(
            '支持同层与非同层统一匹配 $角色名$（中文名/英文名/拼音别名均可命中）。\n支持 $角色名|兜底外貌$：命中角色库时用角色卡替换并丢弃竖线后的兜底词；未命中时剥离 $名字| 保留兜底外貌。\n衣柜默认「不锁定服装」，只替换精准外貌/发型，不覆盖正文里写的衣服和首饰。\n点数消耗：纯文字替换 0 点数（免费）；绑定角色参考图带图生图消耗付费/订阅点数（Anlas）。',
            '角色与换装说明'
          )}
        </h3>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-enabled">
            启用角色库
            ${renderHelpBtn('开启后，出图前会自动展开命中的角色外貌（以及选中的锁定服装），0 点数。', '启用角色库')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-enabled" ${cCfg.enabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-stripUnmatched">
            未命中 $名字$ 自动整段清除（防污染）
            ${renderHelpBtn('无论角色库开没开，发给 NovelAI 前都会兜底剥离 $名字|兜底外貌$ 的符号、未命中的 $路人$ 以及漏写闭合 $ 的残片，保证 NovelAI 永远只收到干净英文标签。', '未命中清除说明')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-stripUnmatched" ${cCfg.stripUnmatchedTokens !== false ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-dedupe">
            命中角色时本地自动清理冲突外貌/服装词
            ${renderHelpBtn('纯本地规则判断（无需副 AI、0 点数）：\n• 角色「不锁服装」时：只清理外部冲突的发色/瞳色/发长，绝不碰衣服和首饰；\n• 角色「锁定服装（如礼服）」时：顺带清理该角色括号/分段内外部冲突的英文服装词，防止两套衣服打架，且不误伤同框其他角色和首饰。', '智能去重说明')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-dedupe" ${cCfg.dedupeConflictingTraits ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-autoMatch">
            自动匹配名字（不写 $ 也生效）
            ${renderHelpBtn('提示词里直接写角色名或别名时，也自动替换为角色设定词。', '自动匹配名字')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-autoMatch" ${cCfg.autoMatchNames !== false ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-autoSense">
            正文自动感应（忘写名字也补齐）
            ${renderHelpBtn('扫描清洗后的聊天正文，提到已启用角色时自动补入外貌和已绑定的参考图。', '正文自动感应')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-autoSense" ${cCfg.autoSenseFromText ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-btn-group" style="margin-top:10px;">
        <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-ch-add">+ 新建角色</button>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-ch-copy-rules">复制同层提示词规则</button>
        ${
          legacy
            ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-ch-import-legacy">从旧版导入角色</button>`
            : ''
        }
      </div>
    </section>

    <section class="hm-section">
      <div class="hm-section-head">
        <h3 class="hm-section-title">角色卡片（${items.length}）</h3>
        <span class="hm-section-sub">点击展开编辑</span>
      </div>

      ${
        items.length === 0
          ? `<div class="hm-empty">还没有角色卡片。<br/>点击上方「+ 新建角色」，填好名字/中英拼音别名和精准发型外貌，就能用 <code>$角色名$</code> 或 <code>$角色名|兜底外貌$</code> 稳定出图。</div>`
          : `<div class="hm-char-list" id="hm-ch-list"></div>`
      }
    </section>
  `;

  bindCollapsibleSections(containerEl);

  // 顶部开关与按钮事件
  containerEl.querySelector('#hm-ch-enabled').addEventListener('change', (e) => {
    cCfg.enabled = e.target.checked;
    const swSec = containerEl.querySelector('[data-sec-id="chars_switches"]');
    if (swSec) {
      const sumText = cCfg.enabled ? '已启用' : '已关闭';
      swSec.setAttribute('data-sec-summary', sumText);
      const sumSpan = swSec.querySelector('.hm-sec-summary');
      if (sumSpan) sumSpan.textContent = sumText;
    }
    saveConfig('characters');
  });

  containerEl.querySelector('#hm-ch-stripUnmatched').addEventListener('change', (e) => {
    cCfg.stripUnmatchedTokens = e.target.checked;
    saveConfig('characters');
  });

  containerEl.querySelector('#hm-ch-dedupe').addEventListener('change', (e) => {
    cCfg.dedupeConflictingTraits = e.target.checked;
    saveConfig('characters');
  });

  containerEl.querySelector('#hm-ch-autoMatch').addEventListener('change', (e) => {
    cCfg.autoMatchNames = e.target.checked;
    saveConfig('characters');
  });

  containerEl.querySelector('#hm-ch-autoSense').addEventListener('change', (e) => {
    cCfg.autoSenseFromText = e.target.checked;
    saveConfig('characters');
  });

  containerEl.querySelector('#hm-ch-add').addEventListener('click', () => {
    const item = createCharacterItem({ name: `角色 ${items.length + 1}` });
    cCfg.items.push(item);
    syncPresetBaselineOnly('character', item.id, cfg);
    cCfg.enabled = true;
    expandedCharId = item.id;
    saveConfig('characters', true);
    renderCharactersTab(containerEl, { showToast });
    showToast('已新建角色卡片（默认不锁服装，仅替换精准外貌/发型）', 'success');
  });

  containerEl.querySelector('#hm-ch-copy-rules').addEventListener('click', async () => {
    const text = buildInlinePromptRulesCopy(cfg);
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制同层提示词规则，可直接粘贴进主 AI 预设', 'success');
    } catch {
      showToast('复制失败，请检查浏览器剪贴板权限', 'error');
    }
  });

  containerEl.querySelector('#hm-ch-import-legacy')?.addEventListener('click', () => {
    const count = importLegacyCharacters(legacy, cfg);
    if (count > 0) {
      refreshAllPresetBaselines(cfg);
      saveConfig('characters', true);
      renderCharactersTab(containerEl, { showToast });
      showToast(`成功从旧版导入 ${count} 位角色`, 'success');
    } else {
      showToast('未在旧版配置中发现可导入的新角色', 'info');
    }
  });

  // 渲染角色卡片列表
  const listEl = containerEl.querySelector('#hm-ch-list');
  if (!listEl) return;

  items.forEach((char, idx) => {
    const isExpanded = expandedCharId === char.id;
    const charDirty = isPresetDirty('character', char.id, cfg);
    const activeOutfit = getActiveOutfit(char);
    const isNoOutfitLock = !activeOutfit;
    const card = document.createElement('div');
    card.className = 'hm-char-card';

    const syncAvatarUrl = char.refImageId ? peekConfigImageSync(char.refImageId) : null;
    const avatarInnerHtml = syncAvatarUrl
      ? `<img src="${escapeHtml(syncAvatarUrl)}" alt="${escapeHtml(char.name)}" />`
      : escapeHtml((char.name || '角').slice(0, 1));

    card.innerHTML = `
      <div class="hm-char-head" data-toggle-char="${escapeHtml(char.id)}">
        <div class="hm-char-avatar" data-avatar-box="${escapeHtml(char.id)}">${avatarInnerHtml}</div>
        <div class="hm-char-info">
          <div class="hm-char-name">${escapeHtml(char.name)}${charDirty ? `<span class="hm-draft-mark">未保存</span>` : ''}</div>
          <div class="hm-char-sub">${activeOutfit ? `锁定服装：${escapeHtml(activeOutfit.name)}` : '不锁服装（仅换外貌/发型）'} · $${escapeHtml(char.name)}$${char.aliases ? `（${escapeHtml(char.aliases)}）` : ''}</div>
        </div>
        <label class="hm-switch" data-stop="1">
          <input type="checkbox" class="hm-ch-item-enable" ${char.enabled !== false ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>
      ${
        isExpanded
          ? `
        <div class="hm-char-body">
          <div class="hm-draft-bar is-top is-dirty hm-cf-draft-bar"${charDirty ? '' : ' hidden'}>
            <span class="hm-draft-status hm-cf-draft-text">角色设定有修改</span>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-xs hm-cf-revert">还原</button>
              <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-cf-save">保存角色</button>
            </div>
          </div>
          <div class="hm-grid-2">
            <div class="hm-field">
              <label class="hm-label">角色名称</label>
              <input class="hm-input hm-cf-name" value="${escapeHtml(char.name)}" placeholder="如：林晚" />
            </div>
            <div class="hm-field">
              <label class="hm-label">别名（中文/英文/拼音，用 | 分隔）</label>
              <input class="hm-input hm-cf-aliases" value="${escapeHtml(char.aliases)}" placeholder="晚晚|Lin Wan|linwan" />
            </div>
          </div>

          <div class="hm-field">
            <label class="hm-label">固定外貌与发型（英文标签，替换 $名字$ 时插入）</label>
            <textarea class="hm-textarea hm-mono hm-cf-appearance" rows="2" placeholder="1girl, silver hair, long hair, hime cut, blue eyes, mole under eye">${escapeHtml(char.appearance)}</textarea>
          </div>

          <div class="hm-field">
            <label class="hm-label">个人负面词（选填，防画崩/串色）</label>
            <input class="hm-input hm-mono hm-cf-neg" value="${escapeHtml(char.negativePrompt)}" placeholder="如：short hair, red eyes" />
          </div>

          <div class="hm-field">
            <span class="hm-label">
              角色参考图（锁长相，消耗付费/订阅点数 Anlas）
              ${renderHelpBtn(
                '上传角色立绘后，在 V4.5 / V5 标准档出图时会自动锁住角色长相。\n点数消耗：属于官方精准参考，每次带图生成会消耗 NovelAI 付费/订阅点数（Anlas）。',
                '角色参考图点数说明'
              )}
            </span>
            <div class="hm-btn-group">
              <button type="button" class="hm-btn hm-btn-sm hm-cf-upload-ref">${char.refImageId ? '更换立绘参考图' : '上传立绘参考图'}</button>
              ${char.refImageId ? `<button type="button" class="hm-btn hm-btn-sm hm-btn-danger hm-cf-del-ref">移除参考图</button>` : ''}
              <input type="file" class="hm-cf-ref-file" accept="image/*" style="display:none;" />
            </div>
            <div class="hm-toggle-row" style="margin-top:6px;">
              <div class="hm-toggle-text">
                <label class="hm-toggle-title">命中角色时自动带参考图出图</label>
              </div>
              <label class="hm-switch">
                <input type="checkbox" class="hm-cf-bindRef" ${char.bindToCharRef ? 'checked' : ''} />
                <span class="hm-switch-track"></span>
              </label>
            </div>
          </div>

          <div class="hm-field">
            <div class="hm-section-head" style="margin-bottom:6px;">
              <span class="hm-label" style="margin:0;">TA 的衣柜（可选，默认不锁定服装）</span>
              <button type="button" class="hm-btn hm-btn-xs hm-cf-add-outfit">+ 添一套</button>
            </div>
            <div class="hm-wardrobe-list">
              <div class="hm-outfit-row${isNoOutfitLock ? ' is-active' : ''}">
                <div class="hm-outfit-head">
                  <span style="flex:1;font-size:12px;color:var(--hm-text-soft);">不锁定服装（仅替换外貌/发型，衣服首饰随正文）</span>
                  <button type="button" class="hm-btn hm-btn-xs ${isNoOutfitLock ? 'hm-btn-primary' : ''} hm-of-unlock">${isNoOutfitLock ? '当前模式' : '切换为不锁'}</button>
                </div>
              </div>
              ${(char.outfits || [])
                .map((o, oIdx) => {
                  const active = Boolean(activeOutfit && o.id === activeOutfit.id);
                  return `
                  <div class="hm-outfit-row${active ? ' is-active' : ''}" data-oidx="${oIdx}">
                    <div class="hm-outfit-head">
                      <input class="hm-input hm-of-name" value="${escapeHtml(o.name)}" placeholder="服装名（如：校服/睡衣）" />
                      <button type="button" class="hm-btn hm-btn-xs ${active ? 'hm-btn-primary' : ''} hm-of-wear">${active ? '锁定中' : '锁定这套'}</button>
                      ${(char.outfits || []).length > 1 ? `<button type="button" class="hm-rep-del hm-of-del" title="删除这套服装">×</button>` : ''}
                    </div>
                    <input class="hm-input hm-mono hm-of-prompt" value="${escapeHtml(o.prompt)}" placeholder="英文服装词（留空则不注入衣服），如：white shirt, pleated skirt" />
                  </div>`;
                })
                .join('')}
            </div>
          </div>

          <div class="hm-btn-group" style="justify-content:flex-end;margin-top:8px;">
            <button type="button" class="hm-btn hm-btn-sm hm-btn-danger hm-cf-delete">删除该角色</button>
          </div>
        </div>
      `
          : ''
      }
    `;

    listEl.appendChild(card);

    // 异步加载尚未命中内存缓存的角色头像缩略图
    if (char.refImageId && !syncAvatarUrl) {
      getConfigImage(char.refImageId)
        .then((url) => {
          const box = card.querySelector(`[data-avatar-box="${safeCssEsc(char.id)}"]`);
          if (box && url) {
            box.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(char.name)}" />`;
          }
        })
        .catch(() => {});
    }

    // 展开/收起
    card.querySelector('.hm-char-head').addEventListener('click', (e) => {
      if (e.target.closest('[data-stop]')) return;
      expandedCharId = isExpanded ? null : char.id;
      renderCharactersTab(containerEl, { showToast });
    });

    // 角色启用开关（卡片顶部快捷开关立即同步生效）
    card.querySelector('.hm-ch-item-enable').addEventListener('change', (e) => {
      char.enabled = e.target.checked;
      syncPresetAssetFieldToBaseline('character', char.id, 'enabled', char.enabled, cfg);
      saveConfig('characters');
    });

    if (!isExpanded) return;

    const updateCharDraftUi = () => {
      const dirty = isPresetDirty('character', char.id, cfg);
      const bar = card.querySelector('.hm-cf-draft-bar');
      const headNameEl = card.querySelector('.hm-char-name');
      const headSubEl = card.querySelector('.hm-char-sub');
      const avatarEl = card.querySelector(`[data-avatar-box="${safeCssEsc(char.id)}"]`);
      if (headNameEl) {
        headNameEl.innerHTML = `${escapeHtml(char.name)}${dirty ? `<span class="hm-draft-mark">未保存</span>` : ''}`;
      }
      if (avatarEl && !char.refImageId) {
        avatarEl.textContent = (char.name || '角').slice(0, 1);
      }
      if (headSubEl) {
        const curOutfit = getActiveOutfit(char);
        headSubEl.innerHTML = `${curOutfit ? `锁定服装：${escapeHtml(curOutfit.name)}` : '不锁服装（仅换外貌/发型）'} · $${escapeHtml(char.name)}$${char.aliases ? `（${escapeHtml(char.aliases)}）` : ''}`;
      }
      if (bar) bar.hidden = !dirty;
    };

    card.querySelector('.hm-cf-save')?.addEventListener('click', () => {
      const wasDirty = isPresetDirty('character', char.id, cfg);
      commitPresetSnapshot('character', char.id, cfg);
      updateCharDraftUi();
      showToast(
        wasDirty ? `已保存角色「${char.name}」` : `角色「${char.name}」已是最新保存状态`,
        'success'
      );
    });

    card.querySelector('.hm-cf-revert')?.addEventListener('click', () => {
      if (!isPresetDirty('character', char.id, cfg)) return;
      revertPresetDraft('character', char.id, cfg);
      renderCharactersTab(containerEl, { showToast });
      showToast(`已还原角色「${char.name}」到上次保存状态`);
    });

    // 展开区编辑事件（先实时作用于内存试画，点击「保存角色」才写入持久化；失焦不销毁 DOM，防止吞掉后续按钮点击）
    const syncCharName = (e) => {
      char.name = e.target.value.trim() || '未命名角色';
      updateCharDraftUi();
    };
    card.querySelector('.hm-cf-name').addEventListener('input', syncCharName);
    card.querySelector('.hm-cf-name').addEventListener('change', syncCharName);

    const syncCharAliases = (e) => {
      char.aliases = e.target.value.trim();
      updateCharDraftUi();
    };
    card.querySelector('.hm-cf-aliases').addEventListener('input', syncCharAliases);
    card.querySelector('.hm-cf-aliases').addEventListener('change', syncCharAliases);

    const syncCharAppearance = (e) => {
      char.appearance = e.target.value.trim();
      updateCharDraftUi();
    };
    card.querySelector('.hm-cf-appearance').addEventListener('input', syncCharAppearance);
    card.querySelector('.hm-cf-appearance').addEventListener('change', syncCharAppearance);

    const syncCharNeg = (e) => {
      char.negativePrompt = e.target.value.trim();
      updateCharDraftUi();
    };
    card.querySelector('.hm-cf-neg').addEventListener('input', syncCharNeg);
    card.querySelector('.hm-cf-neg').addEventListener('change', syncCharNeg);

    card.querySelector('.hm-cf-bindRef').addEventListener('change', (e) => {
      char.bindToCharRef = e.target.checked;
      updateCharDraftUi();
    });

    const refFileInput = card.querySelector('.hm-cf-ref-file');
    card.querySelector('.hm-cf-upload-ref').addEventListener('click', () => refFileInput.click());
    refFileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const newId = await saveConfigImage(dataUrl, char.refImageId || '');
        char.refImageId = newId;
        char.bindToCharRef = true;
        syncPresetAssetFieldToBaseline('character', char.id, 'refImageId', newId, cfg);
        syncPresetAssetFieldToBaseline('character', char.id, 'bindToCharRef', true, cfg);
        saveConfig('characters', true);
        if (isCharactersTabActive(containerEl)) {
          renderCharactersTab(containerEl, { showToast });
        }
        showToast('已保存角色立绘参考图', 'success');
      } catch (err) {
        showToast(err?.message || '上传参考图失败', 'error');
      } finally {
        refFileInput.value = '';
      }
    });

    card.querySelector('.hm-cf-del-ref')?.addEventListener('click', async () => {
      if (char.refImageId) {
        await deleteConfigImage(char.refImageId);
      }
      char.refImageId = '';
      char.bindToCharRef = false;
      syncPresetAssetFieldToBaseline('character', char.id, 'refImageId', '', cfg);
      syncPresetAssetFieldToBaseline('character', char.id, 'bindToCharRef', false, cfg);
      saveConfig('characters', true);
      if (isCharactersTabActive(containerEl)) {
        renderCharactersTab(containerEl, { showToast });
      }
      showToast('已移除角色立绘参考图');
    });

    // 衣柜操作（实时生效于内存试画，点「保存角色」才落盘）
    card.querySelector('.hm-cf-add-outfit').addEventListener('click', () => {
      if (!Array.isArray(char.outfits)) char.outfits = [];
      const newOutfit = {
        id: `outfit_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        name: `服装 ${char.outfits.length + 1}`,
        prompt: '',
      };
      char.outfits.push(newOutfit);
      renderCharactersTab(containerEl, { showToast });
    });

    card.querySelector('.hm-of-unlock')?.addEventListener('click', () => {
      char.activeOutfitId = NO_OUTFIT_LOCK_ID;
      renderCharactersTab(containerEl, { showToast });
      showToast(`「${char.name}」已临时设为不锁定服装（点保存角色后永久生效）`);
    });

    card.querySelectorAll('.hm-outfit-row[data-oidx]').forEach((row) => {
      const oIdx = Number(row.dataset.oidx);
      const outfit = char.outfits[oIdx];
      if (!outfit) return;

      const syncOutfitName = (e) => {
        outfit.name = e.target.value.trim() || `服装 ${oIdx + 1}`;
        updateCharDraftUi();
      };
      row.querySelector('.hm-of-name').addEventListener('input', syncOutfitName);
      row.querySelector('.hm-of-name').addEventListener('change', syncOutfitName);

      const syncOutfitPrompt = (e) => {
        outfit.prompt = e.target.value.trim();
        updateCharDraftUi();
      };
      row.querySelector('.hm-of-prompt').addEventListener('input', syncOutfitPrompt);
      row.querySelector('.hm-of-prompt').addEventListener('change', syncOutfitPrompt);
      row.querySelector('.hm-of-wear').addEventListener('click', () => {
        const latestPrompt = row.querySelector('.hm-of-prompt')?.value?.trim() ?? outfit.prompt;
        outfit.prompt = String(latestPrompt || '').trim();
        if (!outfit.prompt) {
          showToast('请先填写这套服装的英文提示词，再锁定服装', 'info');
          return;
        }
        char.activeOutfitId = outfit.id;
        renderCharactersTab(containerEl, { showToast });
        showToast(`「${char.name}」已临时锁定服装「${outfit.name}」（点保存角色后永久生效）`);
      });
      row.querySelector('.hm-of-del')?.addEventListener('click', () => {
        char.outfits.splice(oIdx, 1);
        if (char.activeOutfitId === outfit.id) {
          char.activeOutfitId = NO_OUTFIT_LOCK_ID;
        }
        renderCharactersTab(containerEl, { showToast });
      });
    });

    card.querySelector('.hm-cf-delete').addEventListener('click', async () => {
      if (char.refImageId) {
        await deleteConfigImage(char.refImageId);
      }
      cCfg.items.splice(idx, 1);
      deletePresetBaseline('character', char.id, cfg);
      expandedCharId = null;
      saveConfig('characters', true);
      if (isCharactersTabActive(containerEl)) {
        renderCharactersTab(containerEl, { showToast });
      }
      showToast(`已删除角色「${char.name}」`);
    });
  });
    },
    scrollKey
  );
}

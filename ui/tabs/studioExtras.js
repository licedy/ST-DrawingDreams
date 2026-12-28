/**
 * 「绘梦」画室扩展区 UI：场景自动换画风（触发器） + 画风参考（Vibe 方案分组 / 滤镜库双页签）
 * - 滤镜库与方案分组分离：导入 .naiv4vibe / 上传图片统一存入「滤镜库」，再按需自由编入「方案分组」
 * - 支持每个方案分组独立挑选滤镜、单独开关启用/停用、独立调节参考强度
 * - 支持导入官方 .naiv4vibe / .naiv4vibebundle、旧版 Vibe 分组与预设 .json，并支持从旧版一键继承
 * - 所有说明与点数（Anlas）消耗统一收纳进标题旁「?」问号弹窗，不占额外横幅空间
 */

import {
  getConfig,
  saveConfig,
  getActiveNaiProfile,
  getLegacyChatu8Settings,
  isPresetDirty,
  commitPresetSnapshot,
  syncPresetBaselineOnly,
  revertPresetDraft,
  renamePresetBaseline,
  deletePresetBaseline,
  refreshAllPresetBaselines,
  syncStyleVibeGroupRefToBaseline,
  renameObjectKeyInPlace,
} from '../../core/config.js';
import { createTriggerRule } from '../../core/triggers.js';
import {
  saveConfigImage,
  encodeVibeWithNovelAI,
  getVibeEncodingKeyForModel,
  formatVibeEncodingKeyLabel,
  importVibeFileOrGroupText,
  exportVibeGroupAsJson,
  exportVibeItemAsFile,
  importLegacyVibes,
  resolveVibeItemThumbnail,
  peekVibeItemThumbnailSync,
  hydrateVibeGroupMetadata,
  ensureVibeStore,
  resolveGroupVibeEntries,
  getGroupsContainingVibe,
  addVibeToGroup,
  removeVibeFromGroup,
  deleteVibeFromLibrary,
  upsertFilterIntoLibrary,
  syncConfigAssetsToServer,
  VIBE_ALL_GROUP_ID,
} from '../../core/references.js';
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

function compressPreviewImage(dataUrl, maxSide = 960) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) return resolve(dataUrl);
        const ratio = Math.min(1, maxSide / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * ratio));
        const th = Math.max(1, Math.round(h * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, tw, th);
        const webp = canvas.toDataURL('image/webp', 0.94);
        if (webp && webp.startsWith('data:image/webp')) return resolve(webp);
        resolve(canvas.toDataURL('image/jpeg', 0.94));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function countLegacyVibes(legacy) {
  if (!legacy || typeof legacy !== 'object') return 0;
  const presetsCount =
    legacy.vibePresets && typeof legacy.vibePresets === 'object'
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

let vibeSubTab = 'groups'; // 'groups' | 'library'
let groupEditorMode = ''; // '' | 'create' | 'rename' | 'delete'
let groupRenameTarget = '';
let groupPickerOpen = false;
let confirmDeleteFilterId = '';
let renamingFilterId = '';
let renamingSingleVibe = false;
let pendingThumbFilterId = '';
let vibeRenderToken = 0;
let filePickerOpenUntil = 0;

function markFilePickerOpening() {
  filePickerOpenUntil = Date.now() + 60000;
}

export function renderStudioExtras(
  containerEl,
  { showToast = () => {}, onVibeMutated = null, skipBindCollapsible = false } = {}
) {
  const renderToken = ++vibeRenderToken;
  const rerender = () => {
    const hostScroll = containerEl.closest?.('.hm-content') || null;
    const scrollKey = hostScroll?.dataset?.hmActiveTab ? `panel_tab:${hostScroll.dataset.hmActiveTab}` : '';
    preserveScrollOnRender(
      hostScroll,
      () => renderStudioExtras(containerEl, { showToast, onVibeMutated, skipBindCollapsible: false }),
      scrollKey
    );
  };
  const notifyVibeMutated = () => {
    if (typeof onVibeMutated === 'function') {
      onVibeMutated();
    }
    if (containerEl.isConnected && renderToken === vibeRenderToken) {
      rerender();
    }
  };
  const renderVibeThumbBoxAttrAndInner = (item, fallbackLabel = 'Vibe', extraAttrs = '') => {
    const syncUrl = peekVibeItemThumbnailSync(item);
    if (syncUrl) {
      return `data-vibe-thumb-id="${escapeHtml(item.id)}" data-thumb-loaded="1"${extraAttrs}><img src="${escapeHtml(syncUrl)}" alt="Vibe 预览" /`;
    }
    return `data-vibe-thumb-id="${escapeHtml(item.id)}"${extraAttrs}>${fallbackLabel}`;
  };
  const cfg = getConfig();
  const trigCfg = cfg.triggers || (cfg.triggers = { enabled: false, rules: [] });
  const { library, groups: vibeGroups, activeGroupId, activeGroup, libMap } = ensureVibeStore(cfg);
  const refCfg = cfg.references;
  const isGroupMode = Boolean(refCfg.vibeGroupEnabled);
  const isAllMode = activeGroupId === VIBE_ALL_GROUP_ID;
  const groupNames = Object.keys(vibeGroups);
  if (!groupRenameTarget || !vibeGroups[groupRenameTarget]) {
    groupRenameTarget = !isAllMode && vibeGroups[activeGroupId] ? activeGroupId : groupNames[0] || '';
  }
  const groupEntries = resolveGroupVibeEntries(activeGroupId, cfg);
  const activeGroupIdsSet = new Set(activeGroup?.items ? activeGroup.items.map((it) => it.vibeId) : []);
  const allEnabledCount = library.filter((f) => f && f.allEnabled !== false).length;
  const singleFilter = refCfg.activeSingleVibeId ? libMap.get(refCfg.activeSingleVibeId) || null : null;

  const styleNames = Object.keys(cfg.styles.presets || {});
  const activeProfile = getActiveNaiProfile(cfg);
  const currentEncKey = getVibeEncodingKeyForModel(activeProfile.model);
  const legacy = getLegacyChatu8Settings();
  const legacyVibeCount = countLegacyVibes(legacy);

  const enabledEntries = isGroupMode
    ? groupEntries.filter((v) => v && v.enabled !== false)
    : singleFilter
      ? [{ ...singleFilter, enabled: true, strength: refCfg.singleVibeStrength ?? singleFilter.defaultStrength ?? 0.6 }]
      : [];
  const enabledVibeCount = enabledEntries.length;
  const showPicker = isGroupMode && !isAllMode && groupPickerOpen;
  const vibeDraftScope = !isGroupMode ? 'vibeSingle' : isAllMode ? 'vibeAll' : 'vibeGroup';
  const vibeDraftId = vibeDraftScope === 'vibeGroup' ? activeGroupId : '';
  const vibeDirty = isPresetDirty(vibeDraftScope, vibeDraftId, cfg);
  const vibeDraftLabel =
    vibeDraftScope === 'vibeSingle' ? '单条 Vibe' : vibeDraftScope === 'vibeAll' ? '全部滤镜' : `分组「${activeGroupId}」`;

  // 仅当真正无法生效时，给出轻量条件提醒
  const isTavernClient = cfg.novelai?.client === 'jiuguan';
  const mismatchedEnabledVibes = enabledEntries.filter((v) => {
    const avail =
      Array.isArray(v.availableModels) && v.availableModels.length > 0
        ? v.availableModels
        : Object.keys(v.encodings || {});
    if (avail.length === 0) return false;
    return !avail.includes(currentEncKey) && !v.imageId;
  });
  const suggestedModels = Array.from(
    new Set(
      mismatchedEnabledVibes
        .flatMap((v) => (Array.isArray(v.availableModels) ? v.availableModels : Object.keys(v.encodings || {})))
        .map(formatVibeEncodingKeyLabel)
        .filter(Boolean)
    )
  );

  // 渲染「单条 Vibe 生效」页签（未勾选「启用画风组」时）
  const renderSingleModeHtml = () => {
    if (library.length === 0) {
      return `
        <div class="hm-notice" style="margin-top:8px;">
          滤镜库还是空的。先切到「滤镜库」导入 <code>.naiv4vibe</code> 或传图编码，再回来选择要生效的单条 Vibe。
        </div>`;
    }
    const chosen = singleFilter || library[0];
    const avail =
      Array.isArray(chosen.availableModels) && chosen.availableModels.length > 0
        ? chosen.availableModels
        : Object.keys(chosen.encodings || {});
    const encoded = Boolean((chosen.encodings && chosen.encodings[currentEncKey]) || avail.includes(currentEncKey));
    const modelBadges = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join(' / ');
    const statusText = encoded
      ? `${formatVibeEncodingKeyLabel(currentEncKey)} 已就绪`
      : avail.length > 0
        ? '需切换匹配模型'
        : chosen.imageId
          ? '请到滤镜库点「编码」'
          : '未编码';
    const curStr = Number(refCfg.singleVibeStrength ?? chosen.defaultStrength ?? 0.6);

    return `
      <div class="hm-vibe-group-bar" style="margin-top:8px;">
        <span class="hm-label" style="display:block;margin-bottom:5px;">
          选择生效的画风滤镜（单条模式）
          ${renderHelpBtn(
            '当前仅勾选了「启用画风参考」，生图时只会应用下方选中的这 1 条 Vibe。\n如需同时叠加多条滤镜或按组切换方案，请打开上方「启用画风组」开关。',
            '单条画风参考说明'
          )}
        </span>
        <div class="hm-draft-bar is-top is-dirty" id="hm-vg-draft-bar"${vibeDirty ? '' : ' hidden'}>
          <span class="hm-draft-status" id="hm-vg-draft-text">Vibe 强度有修改</span>
          <div class="hm-btn-group">
            <button type="button" class="hm-btn hm-btn-xs" id="hm-vg-revert-bar">还原</button>
            <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-vg-save-bar">保存强度</button>
          </div>
        </div>
        <div class="hm-input-row">
          <select class="hm-select" id="hm-vibe-single-select" style="min-height:32px;">
            ${library
              .map((f) => {
                const av =
                  Array.isArray(f.availableModels) && f.availableModels.length > 0
                    ? f.availableModels
                    : Object.keys(f.encodings || {});
                const ml = av.map(formatVibeEncodingKeyLabel).filter(Boolean).join('/');
                return `<option value="${escapeHtml(f.id)}"${f.id === chosen.id ? ' selected' : ''}>${escapeHtml(f.name || '画风滤镜')}${ml ? `（${escapeHtml(ml)}）` : ''}</option>`;
              })
              .join('')}
          </select>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-single-rename">改名</button>
        </div>
        ${
          renamingSingleVibe
            ? `<div class="hm-inline-confirm" style="margin-top:7px;">
                 <input class="hm-input" id="hm-vibe-single-rename-input" style="flex:1;min-height:30px;" value="${escapeHtml(chosen.name || '')}" placeholder="输入新的滤镜名称（回车保存）" />
                 <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-vibe-single-rename-ok">保存</button>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-single-rename-no">取消</button>
               </div>`
            : ''
        }
      </div>

      <div class="hm-ref-card" style="margin-top:8px;" data-single-vibe-id="${escapeHtml(chosen.id)}">
        <div class="hm-ref-thumb" ${renderVibeThumbBoxAttrAndInner(chosen, 'Vibe')}></div>
        <div class="hm-ref-body">
          <div class="hm-rule-line" style="justify-content:space-between;gap:6px;">
            <span style="font-weight:600;color:var(--hm-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">${escapeHtml(chosen.name || '画风滤镜')}</span>
            <span class="hm-vibe-state is-on">单条生效</span>
          </div>
          <div class="hm-hint" style="margin:0;">
            ${modelBadges ? `${escapeHtml(modelBadges)} · ` : ''}${escapeHtml(statusText)}
          </div>
          <div class="hm-slider-row">
            <span style="display:inline-flex;align-items:center;gap:3px;">参考强度${renderHelpBtn('控制出图时有多贴近这个滤镜的画风与质感，常用 0.50~0.70。', '参考强度说明')}</span>
            <input type="range" id="hm-vibe-single-str" min="0.05" max="1" step="0.05" value="${curStr}" />
            <span id="hm-vibe-single-str-val">${curStr.toFixed(2)}</span>
          </div>
        </div>
      </div>
    `;
  };

  // 渲染「方案分组」页签
  const renderGroupsTabHtml = () => `
    <div class="hm-vibe-group-bar">
      <span class="hm-label" style="display:block;margin-bottom:5px;">
        当前方案（已启用 ${enabledVibeCount}/${groupEntries.length}）
        ${renderHelpBtn(
          '「全部滤镜」是内置视图（不算自定义分组），会直接显示滤镜库里的所有滤镜，方便一键全开/全关或逐条开关。\n你也可以点击「新建」把常用滤镜编成不同方案分组（如「厚涂」「赛璐璐」），同一条滤镜可加入多个分组并各自设置开关与参考强度。\n移出分组或删除分组不会删掉滤镜库里的原滤镜。',
          '方案分组说明'
        )}
      </span>
      <div class="hm-draft-bar is-top is-dirty" id="hm-vg-draft-bar"${vibeDirty ? '' : ' hidden'}>
        <span class="hm-draft-status" id="hm-vg-draft-text">Vibe 方案有修改</span>
        <div class="hm-btn-group">
          <button type="button" class="hm-btn hm-btn-xs" id="hm-vg-revert-bar">还原</button>
          <button type="button" class="hm-btn hm-btn-xs hm-btn-primary" id="hm-vg-save-bar">保存方案</button>
        </div>
      </div>
      <div class="hm-vibe-group-row">
        <select class="hm-select" id="hm-vibe-group-select" style="flex:1;min-width:118px;min-height:31px;">
          <option value="${VIBE_ALL_GROUP_ID}"${isAllMode ? ' selected' : ''}>全部滤镜（${allEnabledCount}/${library.length}）</option>
          ${groupNames
            .map((gName) => {
              const items = vibeGroups[gName]?.items || [];
              const enCnt = items.filter((it) => it && it.enabled !== false).length;
              return `<option value="${escapeHtml(gName)}"${!isAllMode && gName === activeGroupId ? ' selected' : ''}>${escapeHtml(gName)}（${enCnt}/${items.length}）</option>`;
            })
            .join('')}
        </select>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-create">新建</button>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-rename"${groupNames.length === 0 ? ' disabled' : ''}>改名</button>
        ${
          !isAllMode
            ? `
          ${
            groupEntries.length > 0
              ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vg-export">导出组</button>`
              : ''
          }
          <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-vg-del"${groupNames.length <= 1 ? ' disabled' : ''}>删组</button>
        `
            : ''
        }
      </div>

      ${
        groupEditorMode === 'create' || (groupEditorMode === 'rename' && groupNames.length > 0)
          ? `
        <div class="hm-inline-confirm" style="margin-top:7px;">
          ${
            groupEditorMode === 'rename' && isAllMode
              ? `<select class="hm-select hm-inline-target-sel" id="hm-vg-rename-target" aria-label="选择要改名的分组" style="min-height:30px;">
                   ${groupNames
                     .map(
                       (gName) =>
                         `<option value="${escapeHtml(gName)}"${gName === groupRenameTarget ? ' selected' : ''}>${escapeHtml(gName)}</option>`
                     )
                     .join('')}
                 </select>`
              : ''
          }
          <input class="hm-input" id="hm-vg-name-input" style="flex:1;min-height:30px;" value="${groupEditorMode === 'rename' ? escapeHtml(isAllMode ? groupRenameTarget : activeGroupId) : ''}" placeholder="${groupEditorMode === 'rename' ? '输入新分组名（回车保存）' : '输入新方案名称，如：日系水彩'}" />
          <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-vg-confirm">确定</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-cancel">取消</button>
        </div>`
          : !isAllMode && groupEditorMode === 'delete'
            ? `
        <div class="hm-inline-confirm" style="margin-top:7px;">
          <span>确定删除分组「${escapeHtml(activeGroupId)}」？（滤镜库中的滤镜会完整保留）</span>
          <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-vg-del-confirm">确认删除</button>
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-cancel">取消</button>
        </div>`
            : ''
      }
    </div>

    <div class="hm-btn-group" style="margin:8px 0;">
      ${
        !isAllMode
          ? `<button type="button" class="hm-btn ${showPicker ? 'hm-btn-primary' : ''} hm-btn-sm" id="hm-vg-pick-toggle">
               ${showPicker ? '收起选择' : `+ 挑入滤镜（${library.length}）`}
             </button>`
          : ''
      }
      <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-import-group-btn">+ 导入分组</button>
      ${
        groupEntries.length > 0
          ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-all-on">全启用</button>
             <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-all-off">全停用</button>`
          : ''
      }
    </div>

    ${
      showPicker
        ? `
      <div class="hm-vg-picker" id="hm-vg-picker">
        <div class="hm-vg-picker-head">
          <span>点选滤镜加入或移出「${escapeHtml(activeGroupId)}」</span>
          ${
            library.length === 0
              ? `<button type="button" class="hm-btn hm-btn-xs" id="hm-vg-go-lib">去滤镜库导入</button>`
              : `<button type="button" class="hm-btn hm-btn-xs" id="hm-vg-pick-close">完成</button>`
          }
        </div>
        ${
          library.length === 0
            ? `<div class="hm-notice" style="margin:0;">滤镜库还是空的，先切到「滤镜库」导入 .naiv4vibe 或上传图片。</div>`
            : `<div class="hm-vg-pick-list" data-hm-scroll-key="vg_picker_library">
                ${library
                  .map((f) => {
                    const inGroup = activeGroupIdsSet.has(f.id);
                    const avail =
                      Array.isArray(f.availableModels) && f.availableModels.length > 0
                        ? f.availableModels
                        : Object.keys(f.encodings || {});
                    const modelText = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join('/') || '未编码';
                    return `
                    <button type="button" class="hm-vg-pick-item${inGroup ? ' is-picked' : ''}" data-pick-id="${escapeHtml(f.id)}">
                      <span class="hm-vg-pick-thumb" ${renderVibeThumbBoxAttrAndInner(f, 'V')}></span>
                      <span class="hm-vg-pick-meta">
                        <span class="hm-vg-pick-name">${escapeHtml(f.name || '画风滤镜')}</span>
                        <span class="hm-vg-pick-sub">${escapeHtml(modelText)}</span>
                      </span>
                      <span class="hm-vg-pick-mark">${inGroup ? '✓ 已在组内' : '+ 加入'}</span>
                    </button>`;
                  })
                  .join('')}
              </div>`
        }
      </div>`
        : ''
    }

    <div style="display:flex;flex-direction:column;gap:7px;" id="hm-vibe-group-list">
      ${
        groupEntries.length === 0
          ? isAllMode
            ? `<div class="hm-notice">滤镜库还是空的。先切换到「滤镜库」导入 <code>.naiv4vibe</code>、<code>.naiv4vibebundle</code> 或从旧版继承，这里会自动显示全部滤镜。</div>`
            : library.length > 0
              ? `<div class="hm-notice">分组「${escapeHtml(activeGroupId)}」还没有滤镜。点击上方「+ 挑入滤镜」即可自由组合。</div>`
              : `<div class="hm-notice">还没有画风滤镜。请先切换到「滤镜库」导入滤镜，或直接点上方「+ 导入分组」。</div>`
          : groupEntries
              .map((entry, i) => {
                const isEnabled = entry.enabled !== false;
                const avail =
                  Array.isArray(entry.availableModels) && entry.availableModels.length > 0
                    ? entry.availableModels
                    : Object.keys(entry.encodings || {});
                const encoded = Boolean(
                  (entry.encodings && entry.encodings[currentEncKey]) || avail.includes(currentEncKey)
                );
                const modelBadges = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join(' / ');
                const statusText = encoded
                  ? `${formatVibeEncodingKeyLabel(currentEncKey)} 已就绪`
                  : avail.length > 0
                    ? '需切换匹配模型'
                    : entry.imageId
                      ? '请到滤镜库点「编码」'
                      : '未编码';

                return `
                <div class="hm-ref-card${isEnabled ? '' : ' is-disabled'}" data-gitem-id="${escapeHtml(entry.id)}">
                  <div class="hm-ref-thumb" ${renderVibeThumbBoxAttrAndInner(entry, 'Vibe')}></div>
                  <div class="hm-ref-body">
                    <div class="hm-rule-line" style="justify-content:space-between;gap:6px;">
                      <div style="display:flex;align-items:center;gap:5px;min-width:0;flex:1;">
                        <span class="hm-vibe-state${isEnabled ? ' is-on' : ''}">${isEnabled ? '已启用' : '已停用'}</span>
                        <span style="font-weight:600;color:var(--hm-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(entry.name || `滤镜 ${i + 1}`)}</span>
                      </div>
                      <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                        <label class="hm-switch hm-switch-sm" title="${isEnabled ? '点击停用此滤镜' : '点击启用此滤镜'}">
                          <input type="checkbox" class="hm-gv-en" ${isEnabled ? 'checked' : ''} />
                          <span class="hm-switch-track"></span>
                        </label>
                        ${
                          !isAllMode
                            ? `<button type="button" class="hm-rep-del hm-gv-remove" title="从本组移出（保留在滤镜库）">×</button>`
                            : ''
                        }
                      </div>
                    </div>
                    <div class="hm-hint" style="margin:0;">
                      ${modelBadges ? `${escapeHtml(modelBadges)} · ` : ''}${escapeHtml(statusText)}
                    </div>
                    <div class="hm-slider-row">
                      <span style="display:inline-flex;align-items:center;gap:3px;">参考强度${renderHelpBtn('控制生图时有多贴近这个滤镜的画风与质感。常用 0.50~0.70；不同分组可为同一滤镜设不同强度。', '参考强度说明')}</span>
                      <input type="range" class="hm-gv-str" min="0.05" max="1" step="0.05" value="${entry.strength ?? 0.6}" />
                      <span class="hm-gv-str-val">${Number(entry.strength ?? 0.6).toFixed(2)}</span>
                    </div>
                  </div>
                </div>`;
              })
              .join('')
      }
    </div>
  `;

  // 渲染「滤镜库」页签（纯粹的滤镜资产管理：导入、改名、换预览图、图片编码、导出、删除）
  const renderLibraryTabHtml = () => `
    <div class="hm-btn-group" style="margin:8px 0;">
      <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-vibe-file-btn">+ 导入 Vibe</button>
      <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-upload">+ 传图编码</button>
      <input type="file" id="hm-vibe-file" accept="image/*" style="display:none;" />
      <input type="file" id="hm-vibe-thumb-input" accept="image/*" style="display:none;" />
      ${
        legacyVibeCount > 0
          ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-inherit-legacy">旧版继承（${legacyVibeCount}）</button>`
          : ''
      }
    </div>

    <div style="display:flex;flex-direction:column;gap:7px;" id="hm-vibe-lib-list">
      ${
        library.length === 0
          ? `<div class="hm-notice">滤镜库为空。点上方「+ 导入 Vibe」可导入 <code>.naiv4vibe</code>、<code>.naiv4vibebundle</code> 或旧版预设/分组 <code>.json</code>；支持为每条滤镜改名和更换预览图。</div>`
          : library
              .map((f, i) => {
                const avail =
                  Array.isArray(f.availableModels) && f.availableModels.length > 0
                    ? f.availableModels
                    : Object.keys(f.encodings || {});
                const encoded = Boolean(
                  (f.encodings && f.encodings[currentEncKey]) || avail.includes(currentEncKey)
                );
                const hasAnyEncoding = Boolean(f.vibeDataId || avail.length > 0);
                const modelBadges = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join(' / ');
                const sourceTag =
                  f.source === 'legacy' ? '旧版继承' : f.source === 'vibe-file' ? 'Vibe 文件' : '图片编码';
                const memberGroups = getGroupsContainingVibe(f.id, cfg);
                const confirmingDel = confirmDeleteFilterId === f.id;
                const isRenaming = renamingFilterId === f.id;

                return `
                <div class="hm-ref-card" data-lib-id="${escapeHtml(f.id)}">
                  <div class="hm-ref-thumb" ${renderVibeThumbBoxAttrAndInner(f, 'Vibe', ' title="点下方「换图」可自定义预览图"')}></div>
                  <div class="hm-ref-body">
                    <div class="hm-rule-line" style="justify-content:space-between;gap:6px;">
                      <span style="font-weight:600;color:var(--hm-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">${escapeHtml(f.name || `滤镜 ${i + 1}`)}</span>
                      <button type="button" class="hm-rep-del hm-lib-del" title="从滤镜库删除">×</button>
                    </div>
                    <div class="hm-hint" style="margin:0;">
                      ${sourceTag}${modelBadges ? ` · ${escapeHtml(modelBadges)}` : ' · 未编码'}
                    </div>
                    ${
                      f.imageId || currentEncKey === 'v3'
                        ? `<div class="hm-slider-row">
                             <span style="display:inline-flex;align-items:center;gap:3px;">提取信息${renderHelpBtn('仅在「传图在线编码（2 Anlas）」或使用 NAI V3 模型时起作用：决定从原图提取多少细节（默认 1.00）。调低（如 0.40~0.60）只取色调笔触、不照搬构图。调整后需点「重编」生效。', '提取信息说明')}</span>
                             <input type="range" class="hm-lib-info" min="0.05" max="1" step="0.05" value="${f.infoExtracted ?? 1}" />
                             <span class="hm-lib-info-val">${Number(f.infoExtracted ?? 1).toFixed(2)}</span>
                           </div>`
                        : `<div class="hm-hint" style="margin:0;display:flex;align-items:center;gap:4px;">
                             <span>内置提取信息：${Number(f.infoExtracted ?? 1).toFixed(2)}</span>
                             ${renderHelpBtn('已编码的 .naiv4vibe 或旧版继承滤镜已将提取信息写入编码中，出图时只需调节参考强度。', '提取信息说明')}
                           </div>`
                    }
                    <div class="hm-btn-group">
                      <button type="button" class="hm-btn hm-btn-xs hm-lib-rename">改名</button>
                      <button type="button" class="hm-btn hm-btn-xs hm-lib-thumb">换图</button>
                      ${
                        f.imageId
                          ? `<button type="button" class="hm-btn hm-btn-xs hm-lib-encode">${encoded ? '重编(2)' : `编码(2)`}</button>`
                          : ''
                      }
                      ${
                        hasAnyEncoding
                          ? `<button type="button" class="hm-btn hm-btn-xs hm-lib-export">导出</button>`
                          : ''
                      }
                    </div>
                    ${
                      isRenaming
                        ? `<div class="hm-inline-confirm" style="margin-top:4px;">
                             <input class="hm-input hm-lib-rename-input" style="flex:1;min-height:28px;font-size:12px;" value="${escapeHtml(f.name || '')}" placeholder="输入新名称" />
                             <button type="button" class="hm-btn hm-btn-xs hm-btn-primary hm-lib-rename-ok">保存</button>
                             <button type="button" class="hm-btn hm-btn-xs hm-lib-rename-no">取消</button>
                           </div>`
                        : ''
                    }
                    ${
                      confirmingDel
                        ? `<div class="hm-inline-confirm" style="margin-top:4px;">
                             <span>${memberGroups.length > 0 ? `正在 ${memberGroups.length} 个分组中使用，确定删除？` : '确定从滤镜库删除？'}</span>
                             <button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-lib-del-yes">确认删</button>
                             <button type="button" class="hm-btn hm-btn-xs hm-lib-del-no">取消</button>
                           </div>`
                        : ''
                    }
                  </div>
                </div>`;
              })
              .join('')
      }
    </div>
  `;

  const triggerSummary = trigCfg.enabled ? `已开 · ${(trigCfg.rules || []).length} 条` : '未开启';
  const vibeSummary = refCfg.vibeEnabled
    ? isGroupMode
      ? `画风组 · ${isAllMode ? '全部滤镜' : activeGroupId}（${enabledVibeCount}/${groupEntries.length}）`
      : `单条 · ${singleFilter?.name || '未选'}`
    : `未开 · 库 ${library.length}`;

  containerEl.innerHTML = `
    <!-- 场景自动换画风（触发器） -->
    <section class="hm-section" data-sec-id="studio_triggers" data-sec-summary="${escapeHtml(triggerSummary)}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          场景自动换画风
          ${renderHelpBtn(
            '当生图提示词里出现指定关键词（多个词用 | 隔开）时，自动切换到对应画风预设，或顺手追加光影、氛围、负面词。\n点数消耗：0 点数（免费，纯本地改写提示词）。',
            '场景自动换画风说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-tr-add">+ 加规则</button>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-tr-enabled">启用自动换画风</label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-tr-enabled" ${trigCfg.enabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;" id="hm-tr-list">
        ${
          (trigCfg.rules || []).length === 0
            ? `<div class="hm-notice">暂无规则。可点击「+ 加规则」，如出现 <code>night|雨夜</code> 时自动切画风。</div>`
            : trigCfg.rules
                .map((r, idx) => {
                  const isSwitch = r.action === 'switch_style';
                  return `
                  <div class="hm-rule-card" data-tidx="${idx}">
                    <div class="hm-rule-line">
                      <span>当提示词出现</span>
                      <input class="hm-input hm-tr-kw" style="flex:1;min-width:110px;min-height:30px;" value="${escapeHtml(r.keyword)}" placeholder="关键词（多个用 | 隔开）" />
                      <span>时</span>
                    </div>
                    <div class="hm-rule-line">
                      <span>执行</span>
                      <select class="hm-select hm-tr-act" style="width:124px;min-height:30px;">
                        <option value="switch_style"${r.action === 'switch_style' ? ' selected' : ''}>切换画风预设</option>
                        <option value="append_pos"${r.action === 'append_pos' ? ' selected' : ''}>追加正面词</option>
                        <option value="append_end"${r.action === 'append_end' ? ' selected' : ''}>追加后置词</option>
                        <option value="append_neg"${r.action === 'append_neg' ? ' selected' : ''}>追加负面词</option>
                      </select>
                      ${
                        isSwitch
                          ? `<select class="hm-select hm-tr-val" style="flex:1;min-width:105px;min-height:30px;">
                               <option value="">-- 选画风 --</option>
                               ${styleNames
                                 .map((s) => `<option value="${escapeHtml(s)}"${r.value === s ? ' selected' : ''}>${escapeHtml(s)}</option>`)
                                 .join('')}
                             </select>`
                          : `<input class="hm-input hm-tr-val" style="flex:1;min-width:115px;min-height:30px;" value="${escapeHtml(r.value)}" placeholder="输入要追加的英文词" />`
                      }
                    </div>
                    <div class="hm-rule-line" style="justify-content:space-between;">
                      <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                        <input type="checkbox" class="hm-tr-rm" ${r.removeKeyword ? 'checked' : ''} />
                        <span>命中后删掉该暗号词</span>
                      </label>
                      <button type="button" class="hm-btn hm-btn-xs hm-btn-danger hm-tr-del">删除</button>
                    </div>
                  </div>`;
                })
                .join('')
        }
      </div>
    </section>

    <!-- 画风参考（Vibe）：方案分组 + 滤镜库 -->
    <section class="hm-section" data-sec-id="studio_vibe" data-sec-summary="${escapeHtml(vibeSummary)}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          画风参考（Vibe）
          ${renderHelpBtn(
            '采用「方案分组 + 滤镜库」分离设计：\n1. 「滤镜库」只负责导入、图片编码、导出与删除你的全部 Vibe 滤镜。\n2. 「方案分组」默认提供内置「全部滤镜」视图（直接启停所有滤镜），也可自建多个自定义分组自由挑选编组与调强度。\n点数消耗：\n· 导入 .naiv4vibe / 分组 JSON / 复用已编码缓存：0 点数（免费）。\n· 上传普通图片在线编码：消耗 2 付费/订阅点数（Anlas，编一次即可长期免费复用）。\n· 随图生图（Opus 常规尺寸内）：0 额外点数。\n提示：人物长相参考请直接在顶部「角色」页为角色绑定立绘。',
            '画风参考（Vibe）与点数说明'
          )}
        </h3>
      </div>

      ${
        refCfg.vibeEnabled && isTavernClient && enabledVibeCount > 0
          ? `<div class="hm-notice" style="border-color:var(--hm-warn, #d97706);margin-bottom:8px;">
               当前连接方式为「酒馆后端代理」，不支持画风参考（Vibe）。请到上方「生图通道」切换为<b>浏览器直连</b>。
             </div>`
          : ''
      }

      ${
        refCfg.vibeEnabled && !isTavernClient && mismatchedEnabledVibes.length > 0
          ? `<div class="hm-notice" style="border-color:var(--hm-warn, #d97706);margin-bottom:8px;">
               模型不匹配：当前模型为 <b>${escapeHtml(formatVibeEncodingKeyLabel(currentEncKey))}</b>，但当前分组有 ${mismatchedEnabledVibes.length} 条已启用滤镜仅含 <b>${escapeHtml(suggestedModels.join(' / '))}</b> 编码，生图时会自动跳过。
             </div>`
          : ''
      }

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-vibe-enabled">
            启用画风参考（Vibe）
            ${renderHelpBtn(
              '总开关：只开此项时，生图仅使用下方单选的那 1 条 Vibe；再打开「启用画风组」则切换为多条滤镜组合生效。',
              '启用画风参考说明'
            )}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-vibe-enabled" ${refCfg.vibeEnabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-vibe-group-enabled">
            启用画风组（多条组合）
            ${renderHelpBtn(
              '关闭：单条模式（仅选 1 条 Vibe 生效）。\n开启：画风组模式（可在「全部滤镜」或自定义分组里同时启用多条滤镜叠加）。',
              '启用画风组说明'
            )}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-vibe-group-enabled" ${isGroupMode ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      ${
        isGroupMode
          ? `
      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-vibe-norm">
            多张自动平衡权重
            ${renderHelpBtn(
              '画风组同时启用 2 条以上滤镜时，自动归一化总强度，防止画面过拟合或崩坏。',
              '自动平衡权重说明'
            )}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-vibe-norm" ${refCfg.normalizeStrength !== false ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>`
          : ''
      }

      <div class="hm-seg" id="hm-vibe-tabs" style="margin:8px 0 4px;">
        <button type="button" class="hm-seg-btn${vibeSubTab === 'groups' ? ' is-active' : ''}" data-vtab="groups">${isGroupMode ? `画风组（${enabledVibeCount}/${groupEntries.length}）` : '单条生效'}</button>
        <button type="button" class="hm-seg-btn${vibeSubTab === 'library' ? ' is-active' : ''}" data-vtab="library">滤镜库（${library.length}）</button>
      </div>

      <!-- 隐藏文件选择器（不设 accept，防止手机系统把 .naiv4vibe 灰掉不可选） -->
      <input type="file" id="hm-vibe-naiv4-input" multiple style="display:none;" />

      ${
        vibeSubTab === 'groups'
          ? isGroupMode
            ? renderGroupsTabHtml()
            : renderSingleModeHtml()
          : renderLibraryTabHtml()
      }
    </section>
  `;

  // ---------- 异步加载尚未命中内存缓存的缩略图 & 校验编码元数据 ----------
  const libById = new Map(library.map((f) => [f.id, f]));
  containerEl.querySelectorAll('[data-vibe-thumb-id]').forEach((box) => {
    if (box.dataset.thumbLoaded === '1') return;
    const id = box.dataset.vibeThumbId;
    const item = libById.get(id);
    if (!item) return;
    resolveVibeItemThumbnail(item)
      .then((url) => {
        if (renderToken !== vibeRenderToken) return;
        if (url) {
          box.dataset.thumbLoaded = '1';
          box.innerHTML = `<img src="${escapeHtml(url)}" alt="Vibe 预览" />`;
        }
      })
      .catch(() => {});
  });

  if (library.length > 0) {
    hydrateVibeGroupMetadata(library)
      .then(({ changed, statusById }) => {
        if (renderToken !== vibeRenderToken) return;
        if (changed) {
          saveConfig('references');
          const hasActiveInteraction =
            Date.now() < filePickerOpenUntil ||
            Boolean(document.querySelector('.hm-dd-portal')) ||
            Boolean(document.activeElement && containerEl.contains(document.activeElement) && document.activeElement.tagName === 'INPUT');
          if (!hasActiveInteraction) {
            rerender();
            return;
          }
        }
        const safeEsc = (s) =>
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(String(s ?? ''))
            : String(s ?? '').replace(/["\\]/g, '\\$&');
        library.forEach((item) => {
          const st = statusById.get(item.id);
          if (st && !st.readable) {
            const card =
              containerEl.querySelector(`[data-gitem-id="${safeEsc(item.id)}"]`) ||
              containerEl.querySelector(`[data-lib-id="${safeEsc(item.id)}"]`);
            const hint = card?.querySelector('.hm-hint');
            if (hint && !hint.textContent.includes('未读取到编码数据')) {
              hint.textContent = `${hint.textContent} · 未读取到编码数据`;
            }
          }
        });
      })
      .catch(() => {});
  }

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
    rerender();
  });
  containerEl.querySelectorAll('[data-tidx]').forEach((card) => {
    const idx = Number(card.dataset.tidx);
    const rule = trigCfg.rules[idx];
    if (!rule) return;

    const syncTrigKw = (e) => {
      rule.keyword = e.target.value.trim();
      saveConfig('triggers');
    };
    card.querySelector('.hm-tr-kw').addEventListener('input', syncTrigKw);
    card.querySelector('.hm-tr-kw').addEventListener('change', syncTrigKw);
    card.querySelector('.hm-tr-act').addEventListener('change', (e) => {
      rule.action = e.target.value;
      if (rule.action === 'switch_style' && !styleNames.includes(rule.value)) {
        rule.value = styleNames[0] || '';
      }
      saveConfig('triggers');
      rerender();
    });
    const valCtrl = card.querySelector('.hm-tr-val');
    if (valCtrl) {
      const syncTrigVal = (e) => {
        rule.value = e.target.value.trim();
        saveConfig('triggers');
      };
      if (valCtrl.tagName === 'INPUT' || valCtrl.tagName === 'TEXTAREA') {
        valCtrl.addEventListener('input', syncTrigVal);
      }
      valCtrl.addEventListener('change', syncTrigVal);
    }
    card.querySelector('.hm-tr-rm').addEventListener('change', (e) => {
      rule.removeKeyword = e.target.checked;
      saveConfig('triggers');
    });
    card.querySelector('.hm-tr-del').addEventListener('click', () => {
      trigCfg.rules.splice(idx, 1);
      saveConfig('triggers');
      rerender();
    });
  });

  // ---------- Vibe 通用开关 & 双页签切换 ----------
  containerEl.querySelector('#hm-vibe-enabled').addEventListener('change', (e) => {
    refCfg.vibeEnabled = e.target.checked;
    saveConfig('references');
    rerender();
  });
  containerEl.querySelector('#hm-vibe-group-enabled').addEventListener('change', (e) => {
    refCfg.vibeGroupEnabled = e.target.checked;
    if (e.target.checked && !refCfg.vibeEnabled) {
      refCfg.vibeEnabled = true;
    }
    groupEditorMode = '';
    groupPickerOpen = false;
    saveConfig('references', true);
    rerender();
  });
  containerEl.querySelector('#hm-vibe-norm')?.addEventListener('change', (e) => {
    refCfg.normalizeStrength = e.target.checked;
    saveConfig('references');
  });

  containerEl.querySelectorAll('#hm-vibe-tabs .hm-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      vibeSubTab = btn.dataset.vtab;
      groupEditorMode = '';
      confirmDeleteFilterId = '';
      renamingFilterId = '';
      rerender();
    });
  });

  // 共享的 Vibe / 分组文件导入器：
  // - .naiv4vibe / .naiv4vibebundle / 旧版预设 .json → 仅存入「滤镜库」，不强行塞进分组
  // - 旧版 Vibe 分组 .json → 同时存入「滤镜库」并建立对应「方案分组」，自动切到「方案分组」展示
  const naiv4Input = containerEl.querySelector('#hm-vibe-naiv4-input');
  naiv4Input.addEventListener('change', async (e) => {
    filePickerOpenUntil = 0;
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    let totalVibes = 0;
    let totalGroups = 0;
    let lastGroupName = '';
    const errs = [];
    try {
      for (const file of files) {
        try {
          const text = await readFileAsText(file);
          const res = await importVibeFileOrGroupText(text, {
            fileName: file.name,
            cfg,
            addToGroupId: '',
          });
          totalVibes += res.vibeCount || 0;
          totalGroups += res.groupCount || 0;
          if (res.firstGroupName) lastGroupName = res.firstGroupName;
        } catch (err) {
          errs.push(`${file.name}：${err?.message || '解析失败'}`);
        }
      }
      if (totalVibes > 0) {
        await syncConfigAssetsToServer(cfg, { cleanBrowserCache: false }).catch(() => {});
        refreshAllPresetBaselines(cfg);
        if (totalGroups > 0) {
          vibeSubTab = 'groups';
          refCfg.vibeEnabled = true;
          refCfg.vibeGroupEnabled = true;
          saveConfig('references', true);
          notifyVibeMutated();
          showToast(`已导入 ${totalGroups} 个分组共 ${totalVibes} 条滤镜（已切至「${lastGroupName}」）`, 'success');
        } else {
          vibeSubTab = 'library';
          saveConfig('references', true);
          notifyVibeMutated();
          showToast(`已导入 ${totalVibes} 条滤镜到「滤镜库」`, 'success');
        }
      }
      if (errs.length > 0) {
        showToast(errs[0], 'error');
      }
    } finally {
      naiv4Input.value = '';
    }
  });

  // 共享 Vibe 方案按需顶部保存 / 还原提示条
  const updateVibeDraftUi = () => {
    const dirty = isPresetDirty(vibeDraftScope, vibeDraftId, cfg);
    const bar = containerEl.querySelector('#hm-vg-draft-bar');
    if (bar) bar.hidden = !dirty;
  };

  const handleSaveVibeDraft = () => {
    const wasDirty = isPresetDirty(vibeDraftScope, vibeDraftId, cfg);
    commitPresetSnapshot(vibeDraftScope, vibeDraftId, cfg);
    updateVibeDraftUi();
    showToast(
      wasDirty ? `已保存 ${vibeDraftLabel}` : `${vibeDraftLabel} 已是最新保存状态`,
      'success'
    );
  };

  const handleRevertVibeDraft = () => {
    if (!isPresetDirty(vibeDraftScope, vibeDraftId, cfg)) return;
    revertPresetDraft(vibeDraftScope, vibeDraftId, cfg);
    notifyVibeMutated();
    showToast(`已还原 ${vibeDraftLabel} 到上次保存状态`);
  };

  containerEl.querySelector('#hm-vg-save-bar')?.addEventListener('click', handleSaveVibeDraft);
  containerEl.querySelector('#hm-vg-revert-bar')?.addEventListener('click', handleRevertVibeDraft);

  // ---------- 页签 1：单条生效 / 画风组事件 ----------
  if (vibeSubTab === 'groups' && !isGroupMode) {
    containerEl.querySelector('#hm-vibe-single-select')?.addEventListener('change', (e) => {
      const nextId = e.target.value;
      refCfg.activeSingleVibeId = nextId;
      renamingSingleVibe = false;
      const picked = libMap.get(nextId);
      if (picked) {
        refCfg.singleVibeStrength = picked.defaultStrength ?? 0.6;
      }
      syncPresetBaselineOnly('vibeSingle', '', cfg);
      saveConfig('references', true);
      rerender();
    });

    containerEl.querySelector('#hm-vibe-single-rename')?.addEventListener('click', () => {
      renamingSingleVibe = !renamingSingleVibe;
      rerender();
      const inp = containerEl.querySelector('#hm-vibe-single-rename-input');
      inp?.focus();
      inp?.select?.();
    });
    const submitSingleRename = () => {
      const targetFilter = singleFilter || library[0] || null;
      if (!targetFilter) return;
      const inp = containerEl.querySelector('#hm-vibe-single-rename-input');
      const nextName = (inp?.value || '').trim().slice(0, 28);
      if (!nextName) return showToast('名称不能为空', 'error');
      targetFilter.name = nextName;
      renamingSingleVibe = false;
      saveConfig('references', true);
      notifyVibeMutated();
      showToast(`已改名为「${nextName}」`, 'success');
    };
    containerEl.querySelector('#hm-vibe-single-rename-ok')?.addEventListener('click', submitSingleRename);
    containerEl.querySelector('#hm-vibe-single-rename-no')?.addEventListener('click', () => {
      renamingSingleVibe = false;
      rerender();
    });
    containerEl.querySelector('#hm-vibe-single-rename-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSingleRename();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        renamingSingleVibe = false;
        rerender();
      }
    });

    const singleSliderEl = containerEl.querySelector('#hm-vibe-single-str');
    const applySingleVibeStrength = (rawVal) => {
      const parsed = Number(rawVal);
      const val = Number.isFinite(parsed) ? Math.min(1, Math.max(0.05, Number(parsed.toFixed(2)))) : 0.6;
      const targetFilter = singleFilter || library[0] || null;
      if (targetFilter && !refCfg.activeSingleVibeId) {
        refCfg.activeSingleVibeId = targetFilter.id;
      }
      refCfg.singleVibeStrength = val;
      if (targetFilter) targetFilter.defaultStrength = val;
      const valEl = containerEl.querySelector('#hm-vibe-single-str-val');
      if (valEl) valEl.textContent = val.toFixed(2);
      updateVibeDraftUi();
    };
    singleSliderEl?.addEventListener('input', (e) => applySingleVibeStrength(e.target.value));
    singleSliderEl?.addEventListener('change', (e) => applySingleVibeStrength(e.target.value));
  } else if (vibeSubTab === 'groups') {
    containerEl.querySelector('#hm-vibe-group-select')?.addEventListener('change', (e) => {
      refCfg.activeVibeGroupId = e.target.value;
      if (e.target.value !== VIBE_ALL_GROUP_ID) {
        groupRenameTarget = e.target.value;
      }
      groupEditorMode = '';
      if (e.target.value === VIBE_ALL_GROUP_ID) groupPickerOpen = false;
      saveConfig('references', true);
      rerender();
    });

    containerEl.querySelector('#hm-vg-create')?.addEventListener('click', () => {
      groupEditorMode = groupEditorMode === 'create' ? '' : 'create';
      rerender();
      containerEl.querySelector('#hm-vg-name-input')?.focus();
    });
    containerEl.querySelector('#hm-vg-rename')?.addEventListener('click', () => {
      if (groupNames.length === 0) {
        showToast('暂无自定义分组可改名，请先点击「新建」', 'info');
        return;
      }
      if (groupEditorMode === 'rename') {
        groupEditorMode = '';
      } else {
        groupEditorMode = 'rename';
        groupRenameTarget = !isAllMode && vibeGroups[activeGroupId] ? activeGroupId : groupNames[0] || '';
      }
      rerender();
      const inp = containerEl.querySelector('#hm-vg-name-input');
      inp?.focus();
      inp?.select?.();
    });
    containerEl.querySelector('#hm-vg-rename-target')?.addEventListener('change', (e) => {
      groupRenameTarget = e.target.value;
      const inp = containerEl.querySelector('#hm-vg-name-input');
      if (inp) {
        inp.value = groupRenameTarget;
        inp.focus();
        inp.select?.();
      }
    });
    containerEl.querySelector('#hm-vg-del')?.addEventListener('click', () => {
      if (isAllMode || groupNames.length <= 1) return;
      groupEditorMode = groupEditorMode === 'delete' ? '' : 'delete';
      rerender();
    });
    containerEl.querySelector('#hm-vg-cancel')?.addEventListener('click', () => {
      groupEditorMode = '';
      rerender();
    });

    const submitVibeGroupEditor = () => {
      const inputEl = containerEl.querySelector('#hm-vg-name-input');
      const newName = (inputEl?.value || '').trim().slice(0, 24);
      if (!newName || newName === VIBE_ALL_GROUP_ID || newName === '全部滤镜') {
        showToast('请输入有效的分组名称', 'error');
        return;
      }
      if (groupEditorMode === 'create') {
        if (vibeGroups[newName]) {
          showToast('已有同名分组', 'error');
          return;
        }
        vibeGroups[newName] = { name: newName, items: [] };
        syncPresetBaselineOnly('vibeGroup', newName, cfg);
        refCfg.activeVibeGroupId = newName;
        groupRenameTarget = newName;
        groupEditorMode = '';
        groupPickerOpen = library.length > 0;
        saveConfig('references', true);
        notifyVibeMutated();
        showToast(`已新建分组「${newName}」`, 'success');
      } else if (groupEditorMode === 'rename') {
        const oldName = isAllMode
          ? containerEl.querySelector('#hm-vg-rename-target')?.value || groupRenameTarget
          : activeGroupId;
        const targetGrp = vibeGroups[oldName];
        if (!oldName || !targetGrp) return;
        if (newName === oldName) {
          groupEditorMode = '';
          rerender();
          return;
        }
        if (vibeGroups[newName]) {
          showToast('目标分组名已存在', 'error');
          return;
        }
        targetGrp.name = newName;
        renameObjectKeyInPlace(vibeGroups, oldName, newName);
        renamePresetBaseline('vibeGroup', oldName, newName, cfg);
        if (refCfg.activeVibeGroupId === oldName) {
          refCfg.activeVibeGroupId = newName;
        }
        groupRenameTarget = newName;
        let stylesTouched = false;
        for (const preset of Object.values(cfg.styles?.presets || {})) {
          if (preset?.vibeOverride?.groupId === oldName) {
            preset.vibeOverride.groupId = newName;
            stylesTouched = true;
          }
        }
        if (stylesTouched) {
          syncStyleVibeGroupRefToBaseline(oldName, newName, cfg);
        }
        groupEditorMode = '';
        saveConfig(stylesTouched ? 'styles-and-references' : 'references', true);
        notifyVibeMutated();
        showToast(`分组已改名为「${newName}」`, 'success');
      }
    };
    containerEl.querySelector('#hm-vg-confirm')?.addEventListener('click', submitVibeGroupEditor);
    containerEl.querySelector('#hm-vg-name-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitVibeGroupEditor();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        groupEditorMode = '';
        rerender();
      }
    });

    containerEl.querySelector('#hm-vg-del-confirm')?.addEventListener('click', () => {
      if (isAllMode || groupNames.length <= 1) return;
      const oldName = activeGroupId;
      delete vibeGroups[oldName];
      deletePresetBaseline('vibeGroup', oldName, cfg);
      const fallbackGroup = Object.keys(vibeGroups)[0] || '';
      let stylesTouched = false;
      for (const preset of Object.values(cfg.styles?.presets || {})) {
        if (preset?.vibeOverride?.groupId === oldName) {
          preset.vibeOverride.groupId = fallbackGroup;
          stylesTouched = true;
        }
      }
      if (stylesTouched) {
        syncStyleVibeGroupRefToBaseline(oldName, fallbackGroup, cfg);
      }
      refCfg.activeVibeGroupId = VIBE_ALL_GROUP_ID;
      groupRenameTarget = fallbackGroup;
      groupEditorMode = '';
      saveConfig(stylesTouched ? 'styles-and-references' : 'references', true);
      notifyVibeMutated();
      showToast(`已删除分组「${oldName}」（滤镜库未受影响）`);
    });

    containerEl.querySelector('#hm-vg-export')?.addEventListener('click', async () => {
      if (isAllMode) return;
      try {
        await exportVibeGroupAsJson(activeGroupId, cfg);
        showToast(`已导出分组「${activeGroupId}」(.json)`, 'success');
      } catch (err) {
        showToast(err?.message || '导出分组失败', 'error');
      }
    });

    containerEl.querySelector('#hm-vg-pick-toggle')?.addEventListener('click', () => {
      if (isAllMode) return;
      groupPickerOpen = !groupPickerOpen;
      rerender();
    });
    containerEl.querySelector('#hm-vg-pick-close')?.addEventListener('click', () => {
      groupPickerOpen = false;
      rerender();
    });
    containerEl.querySelector('#hm-vg-go-lib')?.addEventListener('click', () => {
      groupPickerOpen = false;
      vibeSubTab = 'library';
      rerender();
    });

    containerEl.querySelector('#hm-vibe-import-group-btn')?.addEventListener('click', () => {
      markFilePickerOpening();
      naiv4Input.click();
    });

    containerEl.querySelector('#hm-vibe-all-on')?.addEventListener('click', () => {
      if (isAllMode) {
        library.forEach((f) => {
          if (f) f.allEnabled = true;
        });
      } else if (activeGroup) {
        activeGroup.items.forEach((it) => {
          if (it) it.enabled = true;
        });
      }
      rerender();
      showToast(isAllMode ? '已临时启用全部滤镜（点保存后永久生效）' : '已临时启用本组全部滤镜（点保存后永久生效）');
    });
    containerEl.querySelector('#hm-vibe-all-off')?.addEventListener('click', () => {
      if (isAllMode) {
        library.forEach((f) => {
          if (f) f.allEnabled = false;
        });
      } else if (activeGroup) {
        activeGroup.items.forEach((it) => {
          if (it) it.enabled = false;
        });
      }
      rerender();
      showToast(isAllMode ? '已临时停用全部滤镜（点保存后永久生效）' : '已临时停用本组全部滤镜（点保存后永久生效）');
    });

    // 从滤镜库挑入 / 移出（仅自定义分组，先作用于试画草稿，点「保存」落盘）
    if (!isAllMode) {
      containerEl.querySelectorAll('[data-pick-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vibeId = btn.dataset.pickId;
          if (!vibeId) return;
          if (activeGroupIdsSet.has(vibeId)) {
            removeVibeFromGroup(activeGroupId, vibeId, cfg);
          } else {
            addVibeToGroup(activeGroupId, vibeId, cfg);
            refCfg.vibeEnabled = true;
          }
          rerender();
        });
      });
    }

    // 卡片开关、强度与移出（先作用于内存试画，点「保存」才持久化）
    containerEl.querySelectorAll('[data-gitem-id]').forEach((card) => {
      const vibeId = card.dataset.gitemId;
      const entry = groupEntries.find((e) => e.id === vibeId);
      if (!entry) return;

      card.querySelector('.hm-gv-en')?.addEventListener('change', (e) => {
        if (isAllMode) {
          if (entry._filterRef) entry._filterRef.allEnabled = e.target.checked;
        } else if (entry._groupItem) {
          entry._groupItem.enabled = e.target.checked;
        }
        rerender();
      });

      const gvSliderEl = card.querySelector('.hm-gv-str');
      const applyGroupVibeStrength = (rawVal) => {
        const parsed = Number(rawVal);
        const val = Number.isFinite(parsed) ? Math.min(1, Math.max(0.05, Number(parsed.toFixed(2)))) : 0.6;
        if (isAllMode) {
          if (entry._filterRef) entry._filterRef.defaultStrength = val;
        } else if (entry._groupItem) {
          entry._groupItem.strength = val;
        }
        const valEl = card.querySelector('.hm-gv-str-val');
        if (valEl) valEl.textContent = val.toFixed(2);
        updateVibeDraftUi();
      };
      gvSliderEl?.addEventListener('input', (e) => applyGroupVibeStrength(e.target.value));
      gvSliderEl?.addEventListener('change', (e) => applyGroupVibeStrength(e.target.value));

      if (!isAllMode) {
        card.querySelector('.hm-gv-remove')?.addEventListener('click', () => {
          removeVibeFromGroup(activeGroupId, vibeId, cfg);
          rerender();
          showToast(`已从「${activeGroupId}」暂移出（点保存后永久生效）`);
        });
      }
    });
  } else {
    // ---------- 页签 2：滤镜库事件 ----------
    containerEl.querySelector('#hm-vibe-file-btn')?.addEventListener('click', () => {
      markFilePickerOpening();
      naiv4Input.click();
    });

    // 上传普通图片 → 只添加到滤镜库（不强制塞进分组）
    const vibeFile = containerEl.querySelector('#hm-vibe-file');
    containerEl.querySelector('#hm-vibe-upload')?.addEventListener('click', () => {
      markFilePickerOpening();
      vibeFile?.click();
    });
    vibeFile?.addEventListener('change', async (e) => {
      filePickerOpenUntil = 0;
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const imageId = await saveConfigImage(dataUrl);
        upsertFilterIntoLibrary(library, {
          id: `vibe_${Date.now()}`,
          name: file.name.replace(/\.[^.]+$/, '').slice(0, 22) || '画风滤镜',
          imageId,
          vibeDataId: '',
          defaultStrength: 0.6,
          infoExtracted: 1.0,
          encodings: {},
          availableModels: [],
          source: 'image',
        });
        syncPresetBaselineOnly('vibeAll', '', cfg);
        saveConfig('references', true);
        notifyVibeMutated();
        showToast('已加入滤镜库，点「编码」后即可在方案分组中选用', 'success');
      } catch (err) {
        showToast(err?.message || '上传失败', 'error');
      } finally {
        vibeFile.value = '';
      }
    });

    // 从旧版 st-chatu8 一键继承（滤镜入库 + 分组还原 + 预览图落盘同步）
    containerEl.querySelector('#hm-vibe-inherit-legacy')?.addEventListener('click', async () => {
      const latestLegacy = getLegacyChatu8Settings();
      const res = importLegacyVibes(latestLegacy, cfg);
      const { library: nextLib } = ensureVibeStore(cfg);
      if (nextLib.length > 0) {
        await hydrateVibeGroupMetadata(nextLib).catch(() => {});
      }
      await syncConfigAssetsToServer(cfg, { cleanBrowserCache: false }).catch(() => {});
      refreshAllPresetBaselines(cfg);
      saveConfig('references', true);
      if (res.groupCount > 0) vibeSubTab = 'groups';
      notifyVibeMutated();
      if (res.importedCount > 0) {
        showToast(`已继承 ${res.importedCount} 条滤镜与 ${res.groupCount} 个方案分组`, 'success');
      } else if (res.repairedCount > 0) {
        showToast(`已同步补全 ${res.repairedCount} 条旧版滤镜的名称与预览图`, 'success');
      } else {
        showToast('旧版滤镜与分组已全部同步完成，无新增项');
      }
    });

    // 滤镜库共享「换预览图」文件选择器
    const thumbFileInput = containerEl.querySelector('#hm-vibe-thumb-input');
    thumbFileInput?.addEventListener('change', async (e) => {
      filePickerOpenUntil = 0;
      const file = e.target.files?.[0];
      const targetId = pendingThumbFilterId;
      pendingThumbFilterId = '';
      if (!file || !targetId) return;
      const targetFilter = libById.get(targetId);
      if (!targetFilter) return;
      try {
        const rawUrl = await readFileAsDataUrl(file);
        const compressed = await compressPreviewImage(rawUrl, 420);
        const imgId = await saveConfigImage(compressed, targetFilter.previewImageId || '');
        targetFilter.previewImageId = imgId;
        targetFilter.thumbnail = '';
        delete targetFilter._pendingThumbDataUrl;
        saveConfig('references', true);
        notifyVibeMutated();
        showToast(`已更换「${targetFilter.name || '滤镜'}」的预览图`, 'success');
      } catch (err) {
        showToast(err?.message || '更换预览图失败', 'error');
      } finally {
        thumbFileInput.value = '';
      }
    });

    // 滤镜库卡片操作
    containerEl.querySelectorAll('[data-lib-id]').forEach((card) => {
      const vibeId = card.dataset.libId;
      const filter = libById.get(vibeId);
      if (!filter) return;

      const infoSliderEl = card.querySelector('.hm-lib-info');
      const applyLibInfoVal = (rawVal, immediate = false) => {
        const parsed = Number(rawVal);
        const val = Number.isFinite(parsed) ? Math.min(1, Math.max(0.05, Number(parsed.toFixed(2)))) : 1;
        filter.infoExtracted = val;
        const valEl = card.querySelector('.hm-lib-info-val');
        if (valEl) valEl.textContent = val.toFixed(2);
        saveConfig('references', immediate);
      };
      infoSliderEl?.addEventListener('input', (e) => applyLibInfoVal(e.target.value, false));
      infoSliderEl?.addEventListener('change', (e) => applyLibInfoVal(e.target.value, true));

      card.querySelector('.hm-lib-rename')?.addEventListener('click', () => {
        renamingFilterId = renamingFilterId === vibeId ? '' : vibeId;
        confirmDeleteFilterId = '';
        rerender();
        const safeId =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(vibeId)
            : String(vibeId).replace(/["\\]/g, '\\$&');
        const inp = containerEl.querySelector(`[data-lib-id="${safeId}"] .hm-lib-rename-input`);
        inp?.focus();
        inp?.select?.();
      });

      card.querySelector('.hm-lib-rename-no')?.addEventListener('click', () => {
        renamingFilterId = '';
        rerender();
      });

      const submitLibRename = () => {
        const inp = card.querySelector('.hm-lib-rename-input');
        const nextName = (inp?.value || '').trim().slice(0, 28);
        if (!nextName) return showToast('名称不能为空', 'error');
        filter.name = nextName;
        renamingFilterId = '';
        saveConfig('references', true);
        notifyVibeMutated();
        showToast(`已改名为「${nextName}」`, 'success');
      };
      card.querySelector('.hm-lib-rename-ok')?.addEventListener('click', submitLibRename);
      card.querySelector('.hm-lib-rename-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitLibRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          renamingFilterId = '';
          rerender();
        }
      });

      card.querySelector('.hm-lib-thumb')?.addEventListener('click', () => {
        pendingThumbFilterId = vibeId;
        markFilePickerOpening();
        thumbFileInput?.click();
      });

      card.querySelector('.hm-lib-encode')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '编码中...';
        try {
          const encoded = await encodeVibeWithNovelAI({
            imageId: filter.imageId,
            model: activeProfile.model,
            infoExtracted: filter.infoExtracted ?? 1,
            name: filter.name || '',
            existingVibeDataId: filter.vibeDataId || '',
            cfg,
          });
          if (!filter.encodings) filter.encodings = {};
          filter.encodings[encoded.encodingKey] = encoded.vibeDataId;
          filter.vibeDataId = encoded.vibeDataId;
          filter.availableModels = encoded.availableModels;
          saveConfig('references', true);
          showToast(`已编码并缓存（${formatVibeEncodingKeyLabel(encoded.encodingKey)}），后续免费复用`, 'success');
        } catch (err) {
          showToast(err?.message || 'Vibe 编码失败', 'error');
        } finally {
          notifyVibeMutated();
        }
      });

      card.querySelector('.hm-lib-export')?.addEventListener('click', async () => {
        try {
          await exportVibeItemAsFile(filter);
          showToast('已导出 .naiv4vibe 文件', 'success');
        } catch (err) {
          showToast(err?.message || '导出失败', 'error');
        }
      });

      card.querySelector('.hm-lib-del')?.addEventListener('click', () => {
        confirmDeleteFilterId = confirmDeleteFilterId === vibeId ? '' : vibeId;
        renamingFilterId = '';
        rerender();
      });
      card.querySelector('.hm-lib-del-no')?.addEventListener('click', () => {
        confirmDeleteFilterId = '';
        rerender();
      });
      card.querySelector('.hm-lib-del-yes')?.addEventListener('click', async () => {
        confirmDeleteFilterId = '';
        await deleteVibeFromLibrary(vibeId, cfg);
        refreshAllPresetBaselines(cfg);
        saveConfig('references', true);
        notifyVibeMutated();
        showToast('已从滤镜库删除');
      });
    });
  }

  if (!skipBindCollapsible) {
    bindCollapsibleSections(containerEl);
  }
}

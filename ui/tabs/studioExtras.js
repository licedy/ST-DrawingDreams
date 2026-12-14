/**
 * 「绘梦」画室扩展区 UI：场景自动换画风（触发器） + 参考图工坊（画风 Vibe 分组方案 / 人物长相参考）
 * - 支持 Vibe 多分组方案管理（新建/切换/重命名/删除分组、复制到其他分组）
 * - 支持每个 Vibe 单独启用/停用、独立调节参考强度与提取信息
 * - 支持上传 .naiv4vibe / .naiv4vibebundle / .json、上传图片编码、导出 .naiv4vibe、从旧版按分组继承
 * - 明确标注各功能的 NovelAI 点数（Anlas）消耗情况，所有注释放入标题旁「?」弹窗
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
  importVibeFileOrGroupText,
  exportVibeGroupAsJson,
  exportVibeItemAsFile,
  importLegacyVibes,
  resolveVibeItemThumbnail,
  hydrateVibeGroupMetadata,
  ensureVibeGroups,
} from '../../core/references.js';
import { renderHelpBtn } from '../helpTip.js';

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

let refSubTab = 'vibe'; // vibe | charRef
let groupEditorMode = ''; // '' | 'create' | 'rename' | 'delete'
let vibeRenderToken = 0;

export function renderStudioExtras(containerEl, { showToast = () => {} } = {}) {
  const renderToken = ++vibeRenderToken;
  const cfg = getConfig();
  const trigCfg = cfg.triggers || (cfg.triggers = { enabled: false, rules: [] });
  const { groups: vibeGroups, activeGroupId, activeGroup } = ensureVibeGroups(cfg);
  const refCfg = cfg.references;
  const groupNames = Object.keys(vibeGroups);
  const activeVibes = activeGroup.vibes;

  const styleNames = Object.keys(cfg.styles.presets || {});
  const activeProfile = getActiveNaiProfile(cfg);
  const currentEncKey = getVibeEncodingKeyForModel(activeProfile.model);
  const charsWithRef = (cfg.characters?.items || []).filter((c) => c && c.refImageId);
  const legacy = getLegacyChatu8Settings();
  const legacyVibeCount = countLegacyVibes(legacy);

  const enabledVibes = activeVibes.filter((v) => v && v.enabled !== false);
  const enabledVibeCount = enabledVibes.length;

  // 检测当前生图通道与模型是否会导致 Vibe 无法生效，给用户直观提醒
  const isTavernClient = cfg.novelai?.client === 'jiuguan';
  const mismatchedEnabledVibes = enabledVibes.filter((v) => {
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

  containerEl.innerHTML = `
    <!-- 场景自动换画风（触发器） -->
    <section class="hm-section">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          场景自动换画风
          ${renderHelpBtn(
            '当生图提示词里出现指定关键词（多个词用 | 隔开）时，自动切换到对应画风预设，或顺手追加光影、氛围、负面词。\n点数消耗：0 点数（免费，纯本地改写提示词）。',
            '场景自动换画风说明'
          )}
        </h3>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-tr-add">+ 加一条规则</button>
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

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px;" id="hm-tr-list">
        ${
          (trigCfg.rules || []).length === 0
            ? `<div class="hm-notice">暂无规则。可点击「+ 加一条规则」，如出现 <code>night|雨夜</code> 时自动切画风。</div>`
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
                        <span>命中后删掉该暗号词</span>
                      </label>
                      <button type="button" class="hm-btn hm-btn-sm hm-btn-danger hm-tr-del">删除</button>
                    </div>
                  </div>`;
                })
                .join('')
        }
      </div>
    </section>

    <!-- 参考图工坊（Vibe 分组方案 + 人物长相参考） -->
    <section class="hm-section">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          参考图工坊
          ${renderHelpBtn(
            '这里集中管理「画风参考（Vibe）」与「人物长相参考（精准参考）」。\nVibe 支持按方案分组管理，切换不同方案即可秒换一整套画风参考；每条 Vibe 还可单独开关停用。\n点数说明：\n· Vibe：导入 .naiv4vibe 或复用缓存 0 点数（免费）；上传普通图片在线编码消耗 2 付费/订阅点数（Anlas，单次有效）；随图生图在 Opus 常规尺寸内 0 额外点数。\n· 人物长相参考（V4.5/V5）：消耗付费/订阅点数（Anlas），按官方每张参考图费率计费。',
            '参考图工坊与点数说明'
          )}
        </h3>
      </div>

      <div class="hm-seg" id="hm-ref-tabs" style="margin-bottom:12px;">
        <button type="button" class="hm-seg-btn${refSubTab === 'vibe' ? ' is-active' : ''}" data-sub="vibe">画风参考（Vibe）</button>
        <button type="button" class="hm-seg-btn${refSubTab === 'charRef' ? ' is-active' : ''}" data-sub="charRef">人物长相参考</button>
      </div>

      ${
        refSubTab === 'vibe'
          ? `
        <div class="hm-cost-tag">
          点数：导入 .naiv4vibe / 分组 JSON / 复用缓存 <b>0 点数（免费）</b> · 上传图片编码 <b>2 付费/订阅点数 (Anlas)</b> · Opus 常规出图 <b>0 额外点数</b>
        </div>

        ${
          refCfg.vibeEnabled && isTavernClient && enabledVibeCount > 0
            ? `<div class="hm-notice" style="border-color:var(--hm-warn, #d97706);margin-bottom:8px;">
                 当前连接方式为「酒馆后端代理」，不支持画风参考（Vibe）。请到上方「生图通道」切换为<b>浏览器直连</b>，Vibe 才会生效。
               </div>`
            : ''
        }

        ${
          refCfg.vibeEnabled && !isTavernClient && mismatchedEnabledVibes.length > 0
            ? `<div class="hm-notice" style="border-color:var(--hm-warn, #d97706);margin-bottom:8px;">
                 模型不匹配：当前模型为 <b>${escapeHtml(formatVibeEncodingKeyLabel(currentEncKey))}</b>，但有 ${mismatchedEnabledVibes.length} 条已启用的 Vibe 仅含 <b>${escapeHtml(suggestedModels.join(' / '))}</b> 编码，生图时会自动跳过。请切换到对应模型即可立即生效。
               </div>`
            : ''
        }

        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-vibe-enabled">
              启用画风参考（Vibe）
              ${renderHelpBtn(
                '开启后，每次出图会自动携带当前「激活分组」内已启用的所有 Vibe。\n可随时关掉总开关，或单独停用分组里的某几张 Vibe。',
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
            <label class="hm-toggle-title" for="hm-vibe-norm">
              多张自动平衡权重
              ${renderHelpBtn(
                '当同一分组启用 2 张以上 Vibe 时，开启此项会让官方自动归一化总强度，避免画面崩坏或过拟合。',
                '自动平衡权重说明'
              )}
            </label>
          </div>
          <label class="hm-switch">
            <input type="checkbox" id="hm-vibe-norm" ${refCfg.normalizeStrength !== false ? 'checked' : ''} />
            <span class="hm-switch-track"></span>
          </label>
        </div>

        <!-- Vibe 分组方案管理栏 -->
        <div class="hm-vibe-group-bar">
          <div class="hm-field-head" style="margin-bottom:6px;">
            <span class="hm-label" style="margin:0;">
              当前方案分组（已启用 ${enabledVibeCount}/${activeVibes.length}）
              ${renderHelpBtn(
                '可以把不同画师/题材的 Vibe 分门别类放到不同分组里（如「厚涂」「赛璐璐」「水彩」），平时一键切换方案即可。\n支持直接导入原版插件导出的 Vibe 分组 .json，也支持将当前分组导出为兼容旧版的 .json。\n删除分组不会破坏从旧版继承的底层缓存数据。',
                'Vibe 分组方案说明'
              )}
            </span>
          </div>
          <div class="hm-vibe-group-row">
            <select class="hm-select" id="hm-vibe-group-select" style="flex:1;min-width:120px;min-height:34px;">
              ${groupNames
                .map((gName) => {
                  const list = vibeGroups[gName]?.vibes || [];
                  const enCnt = list.filter((v) => v && v.enabled !== false).length;
                  return `<option value="${escapeHtml(gName)}"${gName === activeGroupId ? ' selected' : ''}>${escapeHtml(gName)}（${enCnt}/${list.length}）</option>`;
                })
                .join('')}
            </select>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-create">新建</button>
            <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-rename">改名</button>
            ${
              activeVibes.length > 0
                ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vg-export">导出组</button>`
                : ''
            }
            <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-vg-del"${groupNames.length <= 1 ? ' disabled' : ''}>删组</button>
          </div>

          ${
            groupEditorMode === 'create' || groupEditorMode === 'rename'
              ? `
            <div class="hm-inline-confirm" style="margin-top:8px;">
              <input class="hm-input" id="hm-vg-name-input" style="flex:1;min-height:32px;" value="${groupEditorMode === 'rename' ? escapeHtml(activeGroupId) : ''}" placeholder="${groupEditorMode === 'rename' ? '输入新分组名' : '输入新方案名称，如：日系水彩'}" />
              <button type="button" class="hm-btn hm-btn-sm hm-btn-primary" id="hm-vg-confirm">确定</button>
              <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-cancel">取消</button>
            </div>`
              : groupEditorMode === 'delete'
                ? `
            <div class="hm-inline-confirm" style="margin-top:8px;">
              <span>确定删除分组「${escapeHtml(activeGroupId)}」（含 ${activeVibes.length} 条 Vibe）？</span>
              <button type="button" class="hm-btn hm-btn-sm hm-btn-danger" id="hm-vg-del-confirm">确认删除</button>
              <button type="button" class="hm-btn hm-btn-sm" id="hm-vg-cancel">取消</button>
            </div>`
                : ''
          }
        </div>

        <div class="hm-btn-group" style="margin:10px 0;">
          <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-vibe-file-btn">+ 导入 Vibe / 分组</button>
          <input type="file" id="hm-vibe-naiv4-input" multiple style="display:none;" />
          <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-upload">+ 上传图片编码（2 Anlas）</button>
          <input type="file" id="hm-vibe-file" accept="image/*" style="display:none;" />
          ${
            legacyVibeCount > 0
              ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-inherit-legacy">从旧版继承分组（${legacyVibeCount}）</button>`
              : ''
          }
          ${
            activeVibes.length > 0
              ? `<button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-all-on">全启用</button>
                 <button type="button" class="hm-btn hm-btn-sm" id="hm-vibe-all-off">全停用</button>`
              : ''
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;" id="hm-vibe-list">
          ${
            activeVibes.length === 0
              ? `<div class="hm-notice">当前分组「${escapeHtml(activeGroupId)}」暂无 Vibe。点上方「+ 导入 Vibe / 分组」可导入 <code>.naiv4vibe</code>、<code>.naiv4vibebundle</code> 或原版插件导出的分组 <code>.json</code>；也可以上传图片编码或从旧版一键继承。</div>`
              : activeVibes
                  .map((v, i) => {
                    const isEnabled = v.enabled !== false;
                    const avail =
                      Array.isArray(v.availableModels) && v.availableModels.length > 0
                        ? v.availableModels
                        : Object.keys(v.encodings || {});
                    const encoded = Boolean(
                      (v.encodings && v.encodings[currentEncKey]) || avail.includes(currentEncKey)
                    );
                    const hasAnyEncoding = Boolean(v.vibeDataId || avail.length > 0);
                    const modelBadges = avail.map(formatVibeEncodingKeyLabel).filter(Boolean).join(' / ');
                    const sourceTag =
                      v.source === 'legacy' ? '旧版继承' : v.source === 'vibe-file' ? 'Vibe 文件' : '图片编码';
                    const otherGroups = groupNames.filter((g) => g !== activeGroupId);
                    return `
                    <div class="hm-ref-card${isEnabled ? '' : ' is-disabled'}" data-vidx="${i}">
                      <div class="hm-ref-thumb" data-vibe-thumb-idx="${i}">Vibe</div>
                      <div class="hm-ref-body">
                        <div class="hm-rule-line" style="justify-content:space-between;gap:6px;">
                          <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
                            <span class="hm-vibe-state${isEnabled ? ' is-on' : ''}">${isEnabled ? '已启用' : '已停用'}</span>
                            <span style="font-weight:600;color:var(--hm-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(v.name || `画风图 ${i + 1}`)}</span>
                          </div>
                          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            <label class="hm-switch hm-switch-sm" title="${isEnabled ? '点击停用此 Vibe' : '点击启用此 Vibe'}">
                              <input type="checkbox" class="hm-vb-en" ${isEnabled ? 'checked' : ''} />
                              <span class="hm-switch-track"></span>
                            </label>
                            <button type="button" class="hm-rep-del hm-vb-del" title="移出此分组">×</button>
                          </div>
                        </div>
                        <div class="hm-hint" style="margin:0;">
                          ${sourceTag}${modelBadges ? ` · ${escapeHtml(modelBadges)}` : ' · 未编码'}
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
                          ${
                            v.imageId
                              ? `<button type="button" class="hm-btn hm-btn-sm hm-vb-encode">${encoded ? '重编（2 Anlas）' : `编码 ${formatVibeEncodingKeyLabel(currentEncKey)}（2 Anlas）`}</button>`
                              : `<span class="hm-hint" style="align-self:center;">${encoded ? `已就绪（${formatVibeEncodingKeyLabel(currentEncKey)}，0 点数复用）` : `需切换匹配模型`}</span>`
                          }
                          ${
                            hasAnyEncoding
                              ? `<button type="button" class="hm-btn hm-btn-sm hm-vb-export">导出</button>`
                              : ''
                          }
                          ${
                            otherGroups.length > 0
                              ? `<select class="hm-select hm-vb-copy" style="width:auto;min-height:28px;font-size:11.5px;padding:0 20px 0 7px;">
                                   <option value="">复制到组...</option>
                                   ${otherGroups.map((og) => `<option value="${escapeHtml(og)}">${escapeHtml(og)}</option>`).join('')}
                                 </select>`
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
        <div class="hm-cost-tag">
          点数：启用人物长相参考会消耗 NovelAI <b>付费/订阅点数 (Anlas)</b>（按参考图张数计费，仅 V4.5 / V5 标准档支持，V5 省流档不支持）
        </div>

        <div class="hm-toggle-row">
          <div class="hm-toggle-text">
            <label class="hm-toggle-title" for="hm-cref-enabled">
              启用人物长相参考（V4.5 / V5）
              ${renderHelpBtn(
                '上传角色立绘，生成时锁住人物的五官、发型或服装。\n点数消耗：属于官方精准参考（Character Reference），每次出图会消耗付费/订阅点数（Anlas），即使 Opus 订阅也不免点。',
                '人物长相参考说明'
              )}
            </label>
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
                  <div class="hm-ref-card${c.enabled === false ? ' is-disabled' : ''}" data-cidx="${i}">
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

  // 异步加载 Vibe 缩略图，并校验真实编码模型与底层数据可读性（兼容旧版服务端存储）
  containerEl.querySelectorAll('[data-vibe-thumb-idx]').forEach((box) => {
    const idx = Number(box.dataset.vibeThumbIdx);
    const item = activeVibes[idx];
    if (!item) return;
    resolveVibeItemThumbnail(item)
      .then((url) => {
        if (renderToken !== vibeRenderToken) return;
        if (url) box.innerHTML = `<img src="${escapeHtml(url)}" alt="Vibe 预览" />`;
        else box.textContent = 'Vibe';
      })
      .catch(() => {
        if (renderToken === vibeRenderToken) box.textContent = 'Vibe';
      });
  });

  if (refSubTab === 'vibe' && activeVibes.length > 0) {
    hydrateVibeGroupMetadata(activeVibes)
      .then(({ changed, statusById }) => {
        if (renderToken !== vibeRenderToken) return;
        if (changed) {
          saveConfig('references');
          renderStudioExtras(containerEl, { showToast });
          return;
        }
        // 对确实读不到底层数据的旧版 Vibe 给出直观提示，避免默默不生效
        activeVibes.forEach((item, idx) => {
          const st = statusById.get(item.id);
          if (st && !st.readable) {
            const card = containerEl.querySelector(`[data-vidx="${idx}"]`);
            const hint = card?.querySelector('.hm-hint');
            if (hint && !hint.textContent.includes('未读取到编码数据')) {
              hint.textContent = `${hint.textContent} · ⚠️ 未读取到编码数据`;
            }
          }
        });
      })
      .catch(() => {});
  }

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
      groupEditorMode = '';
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

    // 分组切换
    containerEl.querySelector('#hm-vibe-group-select').addEventListener('change', (e) => {
      refCfg.activeVibeGroupId = e.target.value;
      groupEditorMode = '';
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
    });

    containerEl.querySelector('#hm-vg-create').addEventListener('click', () => {
      groupEditorMode = groupEditorMode === 'create' ? '' : 'create';
      renderStudioExtras(containerEl, { showToast });
    });
    containerEl.querySelector('#hm-vg-rename').addEventListener('click', () => {
      groupEditorMode = groupEditorMode === 'rename' ? '' : 'rename';
      renderStudioExtras(containerEl, { showToast });
    });
    containerEl.querySelector('#hm-vg-del').addEventListener('click', () => {
      if (groupNames.length <= 1) return;
      groupEditorMode = groupEditorMode === 'delete' ? '' : 'delete';
      renderStudioExtras(containerEl, { showToast });
    });
    containerEl.querySelector('#hm-vg-cancel')?.addEventListener('click', () => {
      groupEditorMode = '';
      renderStudioExtras(containerEl, { showToast });
    });

    containerEl.querySelector('#hm-vg-confirm')?.addEventListener('click', () => {
      const inputEl = containerEl.querySelector('#hm-vg-name-input');
      const newName = (inputEl?.value || '').trim().slice(0, 24);
      if (!newName) {
        showToast('请输入分组名称', 'error');
        return;
      }
      if (groupEditorMode === 'create') {
        if (vibeGroups[newName]) {
          showToast('已有同名分组', 'error');
          return;
        }
        vibeGroups[newName] = { name: newName, vibes: [] };
        refCfg.activeVibeGroupId = newName;
        groupEditorMode = '';
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast(`已新建分组「${newName}」`, 'success');
      } else if (groupEditorMode === 'rename') {
        if (newName === activeGroupId) {
          groupEditorMode = '';
          renderStudioExtras(containerEl, { showToast });
          return;
        }
        if (vibeGroups[newName]) {
          showToast('目标分组名已存在', 'error');
          return;
        }
        vibeGroups[newName] = { name: newName, vibes: activeVibes };
        delete vibeGroups[activeGroupId];
        refCfg.activeVibeGroupId = newName;
        groupEditorMode = '';
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast(`分组已改名为「${newName}」`, 'success');
      }
    });

    containerEl.querySelector('#hm-vg-del-confirm')?.addEventListener('click', () => {
      if (groupNames.length <= 1) return;
      const oldName = activeGroupId;
      delete vibeGroups[oldName];
      refCfg.activeVibeGroupId = Object.keys(vibeGroups)[0];
      groupEditorMode = '';
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
      showToast(`已删除分组「${oldName}」`);
    });

    containerEl.querySelector('#hm-vg-export')?.addEventListener('click', async () => {
      try {
        await exportVibeGroupAsJson(activeGroupId, cfg);
        showToast(`已导出分组「${activeGroupId}」(.json)`, 'success');
      } catch (err) {
        showToast(err?.message || '导出分组失败', 'error');
      }
    });

    containerEl.querySelector('#hm-vibe-all-on')?.addEventListener('click', () => {
      activeVibes.forEach((v) => {
        if (v) v.enabled = true;
      });
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
      showToast('已启用本组全部 Vibe', 'success');
    });
    containerEl.querySelector('#hm-vibe-all-off')?.addEventListener('click', () => {
      activeVibes.forEach((v) => {
        if (v) v.enabled = false;
      });
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
      showToast('已停用本组全部 Vibe');
    });

    // 导入 .naiv4vibe / .naiv4vibebundle / 原版 Vibe 分组与预设 .json 文件
    const naiv4Input = containerEl.querySelector('#hm-vibe-naiv4-input');
    containerEl.querySelector('#hm-vibe-file-btn').addEventListener('click', () => naiv4Input.click());
    naiv4Input.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      let totalVibes = 0;
      let totalGroups = 0;
      let lastGroupName = activeGroupId;
      const errs = [];
      try {
        for (const file of files) {
          try {
            const text = await readFileAsText(file);
            const res = await importVibeFileOrGroupText(text, {
              fileName: file.name,
              cfg,
              targetGroupId: refCfg.activeVibeGroupId,
            });
            totalVibes += res.vibeCount || 0;
            totalGroups += res.groupCount || 0;
            if (res.firstGroupName) lastGroupName = res.firstGroupName;
          } catch (err) {
            errs.push(`${file.name}：${err?.message || '解析失败'}`);
          }
        }
        if (totalVibes > 0) {
          refCfg.vibeEnabled = true;
          saveConfig('references', true);
          renderStudioExtras(containerEl, { showToast });
          if (totalGroups > 0) {
            showToast(`已导入 ${totalGroups} 个分组共 ${totalVibes} 条 Vibe（已切至「${lastGroupName}」）`, 'success');
          } else {
            showToast(`已导入 ${totalVibes} 条 Vibe 到分组「${lastGroupName}」`, 'success');
          }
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
        activeVibes.push({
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
        showToast('已添加参考图，点「编码」将消耗 2 Anlas 并长期缓存', 'success');
      } catch (err) {
        showToast(err?.message || '上传失败', 'error');
      } finally {
        vibeFile.value = '';
      }
    });

    // 从旧版 st-chatu8 按分组继承 Vibe（并补齐历史继承条目的名称/原图与真实模型标签）
    containerEl.querySelector('#hm-vibe-inherit-legacy')?.addEventListener('click', async () => {
      const latestLegacy = getLegacyChatu8Settings();
      const res = importLegacyVibes(latestLegacy, cfg);
      const { groups: allGroups } = ensureVibeGroups(cfg);
      for (const grp of Object.values(allGroups)) {
        if (grp && Array.isArray(grp.vibes) && grp.vibes.length > 0) {
          await hydrateVibeGroupMetadata(grp.vibes).catch(() => {});
        }
      }
      saveConfig('references', true);
      renderStudioExtras(containerEl, { showToast });
      if (res.importedCount > 0) {
        showToast(`已继承 ${res.groupCount || 1} 个分组共 ${res.importedCount} 条 Vibe`, 'success');
      } else if (res.repairedCount > 0) {
        showToast(`已同步补全 ${res.repairedCount} 条旧版 Vibe 的名称与预览图`, 'success');
      } else {
        showToast('旧版 Vibe 分组已全部同步完成，无新增项');
      }
    });

    containerEl.querySelectorAll('[data-vidx]').forEach((card) => {
      const idx = Number(card.dataset.vidx);
      const item = activeVibes[idx];
      if (!item) return;

      card.querySelector('.hm-vb-en').addEventListener('change', (e) => {
        item.enabled = e.target.checked;
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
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
          showToast(`已编码并缓存（${formatVibeEncodingKeyLabel(encoded.encodingKey)}），后续复用 0 点数`, 'success');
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
      card.querySelector('.hm-vb-copy')?.addEventListener('change', (e) => {
        const targetGroupName = e.target.value;
        if (!targetGroupName || !vibeGroups[targetGroupName]) return;
        const clone = JSON.parse(JSON.stringify(item));
        clone.id = `vibe_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        clone.legacyKey = '';
        vibeGroups[targetGroupName].vibes.push(clone);
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
        showToast(`已复制到分组「${targetGroupName}」`, 'success');
      });
      card.querySelector('.hm-vb-del').addEventListener('click', async () => {
        // 仅当该 Vibe 非旧版且不在其他分组被引用时，才清理底层存储
        if (item.source !== 'legacy') {
          const usedElsewhere = Object.entries(vibeGroups).some(
            ([gKey, grp]) =>
              gKey !== activeGroupId &&
              (grp?.vibes || []).some(
                (other) =>
                  (item.imageId && other.imageId === item.imageId) ||
                  (item.vibeDataId && other.vibeDataId === item.vibeDataId)
              )
          );
          if (!usedElsewhere) {
            if (item.imageId) await deleteConfigImage(item.imageId);
            if (item.vibeDataId) await deleteConfigImage(item.vibeDataId);
          }
        }
        activeVibes.splice(idx, 1);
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
        saveConfig('references', true);
        renderStudioExtras(containerEl, { showToast });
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

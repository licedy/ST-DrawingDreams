/**
 * 「绘梦」Page 5：角色与换装（单页整合角色卡片 + 专属衣柜 + 三重触发 + 角色立绘参考图绑定）
 */

import { getConfig, saveConfig, getLegacyChatu8Settings } from '../../core/config.js';
import {
  createCharacterItem,
  getActiveOutfit,
  buildInlinePromptRulesCopy,
  importLegacyCharacters,
} from '../../core/characters.js';
import { saveConfigImage, getConfigImage, deleteConfigImage } from '../../core/references.js';
import { renderHelpBtn } from '../helpTip.js';
import { bindCollapsibleSections } from '../collapsible.js';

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
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

let expandedCharId = null;

export function renderCharactersTab(containerEl, { showToast = () => {} } = {}) {
  const cfg = getConfig();
  const cCfg = cfg.characters;
  const items = Array.isArray(cCfg.items) ? cCfg.items : [];
  const legacy = getLegacyChatu8Settings();

  containerEl.innerHTML = `
    <div class="hm-page-head">
      <h2 class="hm-page-title">角色与换装</h2>
      <p class="hm-page-desc">给角色建好外貌卡片和专属衣柜，同层写 <code>$角色名$</code> 或直接出现名字都能自动补全特征不走形。</p>
    </div>

    <section class="hm-section" data-sec-id="chars_switches" data-sec-summary="${cCfg.enabled ? '已启用' : '已关闭'}">
      <div class="hm-section-head">
        <h3 class="hm-section-title">
          触发开关与快捷操作
          ${renderHelpBtn(
            '角色库会自动把 $角色名$、角色别名或正文里提到的角色展开成固定外貌 + 当前穿着的服装词。\n点数消耗：纯文字外貌/换装替换 0 点数（免费）；若给角色绑定了「立绘参考图」并开启自动关联，每次带图出图会消耗 NovelAI 付费/订阅点数（Anlas）。',
            '角色与换装说明'
          )}
        </h3>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-enabled">
            启用角色库
            ${renderHelpBtn('开启后，出图前会自动展开命中的角色外貌与当前服装（0 点数）。', '启用角色库')}
          </label>
        </div>
        <label class="hm-switch">
          <input type="checkbox" id="hm-ch-enabled" ${cCfg.enabled ? 'checked' : ''} />
          <span class="hm-switch-track"></span>
        </label>
      </div>

      <div class="hm-toggle-row">
        <div class="hm-toggle-text">
          <label class="hm-toggle-title" for="hm-ch-autoMatch">
            自动匹配名字（不写 $ 也生效）
            ${renderHelpBtn('提示词里直接写角色名或别名时，自动替换为完整外貌与服装词。', '自动匹配名字')}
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

      <div class="hm-btn-group" style="margin-top:12px;">
        <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" id="hm-ch-add">+ 新建角色</button>
        <button type="button" class="hm-btn hm-btn-sm" id="hm-ch-copy-rules">一键复制同层提示词规则</button>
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
        <span class="hm-section-sub">点击卡片展开编辑与换装</span>
      </div>

      ${
        items.length === 0
          ? `<div class="hm-empty">还没有角色卡片。<br/>点击上方「+ 新建角色」，填好角色名字、外貌和几套衣服，以后只需写 <code>$角色名$</code> 或 <code>$角色名:礼服$</code> 就能稳定出图。</div>`
          : `<div class="hm-char-list" id="hm-ch-list"></div>`
      }
    </section>
  `;

  bindCollapsibleSections(containerEl);

  // 顶部开关与按钮事件
  containerEl.querySelector('#hm-ch-enabled').addEventListener('change', (e) => {
    cCfg.enabled = e.target.checked;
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
    cCfg.enabled = true;
    expandedCharId = item.id;
    saveConfig('characters', true);
    renderCharactersTab(containerEl, { showToast });
    showToast('已新建角色卡片，请填写外貌和服装', 'success');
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
    const activeOutfit = getActiveOutfit(char);
    const card = document.createElement('div');
    card.className = 'hm-char-card';

    card.innerHTML = `
      <div class="hm-char-head" data-toggle-char="${escapeHtml(char.id)}">
        <div class="hm-char-avatar" data-avatar-box="${escapeHtml(char.id)}">${escapeHtml((char.name || '角').slice(0, 1))}</div>
        <div class="hm-char-info">
          <div class="hm-char-name">${escapeHtml(char.name)}</div>
          <div class="hm-char-sub">当前穿着：${escapeHtml(activeOutfit?.name || '未选')} · 暗号：$${escapeHtml(char.name)}$${char.aliases ? `（${escapeHtml(char.aliases)}）` : ''}</div>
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
          <div class="hm-grid-2">
            <div class="hm-field">
              <label class="hm-label">角色名称</label>
              <input class="hm-input hm-cf-name" value="${escapeHtml(char.name)}" placeholder="如：林晚" />
            </div>
            <div class="hm-field">
              <label class="hm-label">别名（用 | 分隔）</label>
              <input class="hm-input hm-cf-aliases" value="${escapeHtml(char.aliases)}" placeholder="晚晚|Lin Wan" />
            </div>
          </div>

          <div class="hm-field">
            <label class="hm-label">固定外貌特征（英文标签）</label>
            <textarea class="hm-textarea hm-mono hm-cf-appearance" rows="2" placeholder="1girl, silver hair, long hair, blue eyes, mole under eye">${escapeHtml(char.appearance)}</textarea>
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
              <span class="hm-label" style="margin:0;">TA 的衣柜（${(char.outfits || []).length} 套）</span>
              <button type="button" class="hm-btn hm-btn-sm hm-cf-add-outfit">+ 添一套衣服</button>
            </div>
            <div class="hm-wardrobe-list">
              ${(char.outfits || [])
                .map((o, oIdx) => {
                  const active = o.id === (activeOutfit && activeOutfit.id);
                  return `
                  <div class="hm-outfit-row${active ? ' is-active' : ''}" data-oidx="${oIdx}">
                    <div class="hm-outfit-head">
                      <input class="hm-input hm-of-name" value="${escapeHtml(o.name)}" placeholder="服装名（如：校服/睡衣）" />
                      <button type="button" class="hm-btn hm-btn-sm ${active ? 'hm-btn-primary' : ''} hm-of-wear">${active ? '正穿着' : '穿上这套'}</button>
                      ${(char.outfits || []).length > 1 ? `<button type="button" class="hm-rep-del hm-of-del" title="删除这套服装">×</button>` : ''}
                    </div>
                    <input class="hm-input hm-mono hm-of-prompt" value="${escapeHtml(o.prompt)}" placeholder="英文服装词，如：white shirt, pleated skirt, ribbon" />
                  </div>`;
                })
                .join('')}
            </div>
          </div>

          <div class="hm-btn-group" style="justify-content:flex-end;">
            <button type="button" class="hm-btn hm-btn-sm hm-btn-danger hm-cf-delete">删除该角色</button>
          </div>
        </div>
      `
          : ''
      }
    `;

    listEl.appendChild(card);

    // 异步加载角色头像缩略图
    if (char.refImageId) {
      getConfigImage(char.refImageId)
        .then((url) => {
          const box = card.querySelector(`[data-avatar-box="${char.id}"]`);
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

    // 角色启用开关
    card.querySelector('.hm-ch-item-enable').addEventListener('change', (e) => {
      char.enabled = e.target.checked;
      saveConfig('characters');
    });

    if (!isExpanded) return;

    // 展开区编辑事件
    card.querySelector('.hm-cf-name').addEventListener('change', (e) => {
      char.name = e.target.value.trim() || '未命名角色';
      saveConfig('characters');
      renderCharactersTab(containerEl, { showToast });
    });
    card.querySelector('.hm-cf-aliases').addEventListener('change', (e) => {
      char.aliases = e.target.value.trim();
      saveConfig('characters');
    });
    card.querySelector('.hm-cf-appearance').addEventListener('change', (e) => {
      char.appearance = e.target.value.trim();
      saveConfig('characters');
    });
    card.querySelector('.hm-cf-neg').addEventListener('change', (e) => {
      char.negativePrompt = e.target.value.trim();
      saveConfig('characters');
    });
    card.querySelector('.hm-cf-bindRef').addEventListener('change', (e) => {
      char.bindToCharRef = e.target.checked;
      saveConfig('characters');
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
        saveConfig('characters', true);
        renderCharactersTab(containerEl, { showToast });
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
      saveConfig('characters', true);
      renderCharactersTab(containerEl, { showToast });
      showToast('已移除角色立绘参考图');
    });

    // 衣柜操作
    card.querySelector('.hm-cf-add-outfit').addEventListener('click', () => {
      if (!Array.isArray(char.outfits)) char.outfits = [];
      const newOutfit = {
        id: `outfit_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        name: `服装 ${char.outfits.length + 1}`,
        prompt: '',
      };
      char.outfits.push(newOutfit);
      saveConfig('characters');
      renderCharactersTab(containerEl, { showToast });
    });

    card.querySelectorAll('.hm-outfit-row').forEach((row) => {
      const oIdx = Number(row.dataset.oidx);
      const outfit = char.outfits[oIdx];
      if (!outfit) return;

      row.querySelector('.hm-of-name').addEventListener('change', (e) => {
        outfit.name = e.target.value.trim() || `服装 ${oIdx + 1}`;
        saveConfig('characters');
      });
      row.querySelector('.hm-of-prompt').addEventListener('change', (e) => {
        outfit.prompt = e.target.value.trim();
        saveConfig('characters');
      });
      row.querySelector('.hm-of-wear').addEventListener('click', () => {
        char.activeOutfitId = outfit.id;
        saveConfig('characters', true);
        renderCharactersTab(containerEl, { showToast });
        showToast(`「${char.name}」已换上「${outfit.name}」`, 'success');
      });
      row.querySelector('.hm-of-del')?.addEventListener('click', () => {
        char.outfits.splice(oIdx, 1);
        if (char.activeOutfitId === outfit.id && char.outfits[0]) {
          char.activeOutfitId = char.outfits[0].id;
        }
        saveConfig('characters');
        renderCharactersTab(containerEl, { showToast });
      });
    });

    card.querySelector('.hm-cf-delete').addEventListener('click', async () => {
      if (char.refImageId) {
        await deleteConfigImage(char.refImageId);
      }
      cCfg.items.splice(idx, 1);
      expandedCharId = null;
      saveConfig('characters', true);
      renderCharactersTab(containerEl, { showToast });
      showToast(`已删除角色「${char.name}」`);
    });
  });
}

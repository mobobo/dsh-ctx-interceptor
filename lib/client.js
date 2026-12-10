// dsh-ctx-interceptor — browser half
// 设置 → 插件 → 「上下文注入拦截器」：
//   ① 有哪些注入环节（kind）
//   ② 每个环节本次注入的真实内容（只读原文）
//   ③ 主人把它改成了什么（可编辑），以及改写后实际生效的结果
//
// 数据面走宿主自有端点（GET /ctx-interceptor/state、POST /ctx-interceptor/override），
// 不依赖第三方包；以 window.__ModuleLoader__.load 闭包格式分发，无需构建。
window.__ModuleLoader__.load({
  id: 'dsh-ctx-interceptor',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const { createElement: h, useState, useEffect, useMemo } = React;

    const CSS_ID = 'dsh-ctx-interceptor/settings-card.css';
    const CSS_TEXT = [
      '.dshx-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:12px;list-style:none;transition:border-color .16s,background .16s}',
      '.dshx-card:hover{border-color:var(--dsw-alias-label-dimmed)}',
      '.dshx-cardOpen{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-dimmed)}',
      '.dshx-header{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:0 0;border:0;border-radius:12px;align-items:center;gap:12px;padding:14px 16px;display:flex}',
      '.dshx-header:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dshx-headText{flex-direction:column;flex:1;gap:4px;min-width:0;display:flex}',
      '.dshx-name{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}',
      '.dshx-description{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}',
      '.dshx-pending{white-space:nowrap;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;flex:none;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}',
      '.dshx-chevron{color:var(--dsw-alias-label-tertiary);flex:none;transition:transform .16s}',
      '.dshx-chevronOpen{transform:rotate(180deg)}',
      '.dshx-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding-bottom:8px}',
      '.dshx-toolbar{align-items:center;gap:8px;padding:12px 0;display:flex;flex-wrap:wrap}',
      '.dshx-toolbarText{min-width:0;flex:1;color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}',
      '.dshx-item{border-top:1px solid var(--dsw-alias-border-l2);flex-direction:column;gap:8px;padding:14px 0;display:flex}',
      '.dshx-itemHead{align-items:center;gap:8px;display:flex;flex-wrap:wrap}',
      '.dshx-kind{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
      '.dshx-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5}',
      '.dshx-badge{white-space:nowrap;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);border-radius:999px;padding:0 8px;font-size:11px;line-height:17px}',
      '.dshx-badgeChanged{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.dshx-det{white-space:nowrap;border:1px solid currentColor;border-radius:999px;padding:0 8px;font-size:11px;line-height:17px;opacity:.9}',
      '.dshx-det-fixed{color:var(--dsw-alias-label-tertiary)}',
      '.dshx-det-workspace{color:var(--dsw-alias-brand-primary)}',
      '.dshx-det-time{color:var(--dsw-alias-label-secondary)}',
      '.dshx-det-memory{color:var(--dsw-alias-label-error)}',
      '.dshx-det-event{color:var(--dsw-alias-label-secondary)}',
      '.dshx-det-unknown{color:var(--dsw-alias-label-tertiary)}',
      '.dshx-select{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);height:30px;font:inherit;color:var(--dsw-alias-label-primary);border-radius:8px;padding:0 8px;font-size:12px;margin-left:auto}',
      '.dshx-select:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}',
      '.dshx-pane{flex-direction:column;gap:4px;display:flex}',
      '.dshx-paneLabel{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:1.5}',
      '.dshx-textarea{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);font:inherit;color:var(--dsw-alias-label-primary);border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.6;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;resize:vertical}',
      '.dshx-textarea:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}',
      '.dshx-textarea:disabled{color:var(--dsw-alias-label-tertiary);cursor:default;opacity:.75}',
      '.dshx-hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}',
      '.dshx-footer{border-top:1px solid var(--dsw-alias-border-l2);justify-content:flex-end;align-items:center;gap:8px;padding:12px 0 4px;display:flex}',
      '.dshx-status{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5}',
      '.dshx-failed{color:var(--dsw-alias-label-error)}',
      '.dshx-ok{color:var(--dsw-alias-label-tertiary)}',
      '.dshx-btn{appearance:none;font:inherit;cursor:pointer;border:1px solid #0000;border-radius:8px;padding:5px 14px;font-size:13px;line-height:1.5}',
      '.dshx-discard{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:0 0}',
      '.dshx-save{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}',
      '.dshx-discard:disabled,.dshx-save:disabled{opacity:.4;cursor:default}',
    ].join('');
    if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') === null) {
      const tag = document.createElement('style');
      tag.dataset.plugin = 'dsh-ctx-interceptor';
      tag.dataset.pluginCss = CSS_ID;
      tag.textContent = CSS_TEXT;
      document.head.appendChild(tag);
    }

    const STATE_URL = '/ctx-interceptor/state';
    const OVERRIDE_URL = '/ctx-interceptor/override';

    const MODES = [
      { value: 'keep', label: '保留原样' },
      { value: 'replace', label: '替换为下文' },
      { value: 'append', label: '追加下文' },
      { value: 'drop', label: '丢弃' },
    ];

    const chevronIcon = h('svg', {
      width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true,
    }, h('path', {
      d: 'M3.5 5.5 7 9l3.5-3.5',
      stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
    }));

    function fetchState() {
      return fetch(STATE_URL, { headers: { accept: 'application/json' } })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('status ' + r.status))));
    }

    function saveOverride(kind, mode, text) {
      return fetch(OVERRIDE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, mode, text }),
      }).then((r) => (r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || ('status ' + r.status))))));
    }

    function stamp(iso) {
      if (typeof iso !== 'string' || iso === '') return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function rowsFor(text, max) {
      const length = typeof text === 'string' ? text.length : 0;
      return Math.min(max, Math.max(4, Math.ceil(length / 110)));
    }

    function makeCard() {
      function InterceptorCard() {
        const [open, setOpen] = useState(false);
        const [state, setState] = useState(null);
        const [drafts, setDrafts] = useState({});
        const [busy, setBusy] = useState(false);
        const [statusText, setStatusText] = useState('');
        const [failed, setFailed] = useState(false);

        const load = () => {
          fetchState()
            .then((next) => {
              setState(next);
              const seed = {};
              for (const item of next.kinds || []) {
                const override = (next.overrides || {})[item.kind];
                seed[item.kind] = {
                  mode: override && override.mode ? override.mode : 'keep',
                  text: override && typeof override.text === 'string' ? override.text : (item.observed || ''),
                };
              }
              setDrafts(seed);
              setFailed(false);
              setStatusText('已读取 ' + (next.kinds || []).length + ' 个注入环节');
            })
            .catch((error) => {
              setFailed(true);
              setStatusText('读取失败：' + (error && error.message ? error.message : String(error)));
            });
        };

        useEffect(() => { load(); }, []);

        const kinds = (state && state.kinds) || [];
        const overrides = (state && state.overrides) || {};

        const totals = useMemo(() => {
          let chars = 0;
          let changed = 0;
          for (const item of kinds) {
            chars += item.chars;
            if (overrides[item.kind]) changed += 1;
          }
          return { chars, changed };
        }, [kinds, overrides]);

        const dirtyKinds = useMemo(() => {
          const out = [];
          for (const item of kinds) {
            const draft = drafts[item.kind];
            if (!draft) continue;
            const current = overrides[item.kind];
            const currentMode = current && current.mode ? current.mode : 'keep';
            const currentText = current && typeof current.text === 'string' ? current.text : '';
            if (draft.mode !== currentMode) { out.push(item.kind); continue; }
            if (draft.mode !== 'keep' && draft.text !== currentText) out.push(item.kind);
          }
          return out;
        }, [kinds, drafts, overrides]);

        const dirty = dirtyKinds.length > 0;

        const setDraft = (kind, patch) => {
          setDrafts((previous) => ({ ...previous, [kind]: { ...previous[kind], ...patch } }));
        };

        const discard = () => { load(); };

        const save = () => {
          setBusy(true);
          setStatusText('保存中…');
          const targets = dirtyKinds.slice();
          let chain = Promise.resolve();
          for (const kind of targets) {
            const draft = drafts[kind];
            chain = chain.then(() => saveOverride(kind, draft.mode, draft.mode === 'keep' ? '' : draft.text));
          }
          chain
            .then(() => { setBusy(false); setStatusText('已保存 ' + targets.length + ' 项'); load(); })
            .catch((error) => {
              setBusy(false);
              setFailed(true);
              setStatusText('保存失败：' + (error && error.message ? error.message : String(error)));
            });
        };

        const effectiveHint = (item, draft) => {
          if (draft.mode === 'keep') return '原样放行，模型看到的就是 ①（' + item.chars + ' 字符）。';
          if (draft.mode === 'drop') return '整条丢弃，模型看不到它（-' + item.chars + ' 字符）。';
          const next = draft.text.length;
          if (draft.mode === 'replace') {
            const delta = next - item.chars;
            return '模型看到的就是 ②（' + next + ' 字符，原 ' + item.chars + '，' +
              (delta >= 0 ? '+' : '') + delta + '）。';
          }
          return '模型看到 ① 全文 + ② 追加（合计 ' + (item.chars + next) + ' 字符）。';
        };

        const body = kinds.map((item) => {
          const draft = drafts[item.kind] || { mode: 'keep', text: item.observed || '' };
          const changed = overrides[item.kind] !== undefined && overrides[item.kind] !== null;
          const editable = draft.mode === 'replace' || draft.mode === 'append';
          return h('div', { className: 'dshx-item', key: item.kind },
            h('div', { className: 'dshx-itemHead' },
              h('span', { className: 'dshx-kind' }, item.kind),
              item.determinism ? h('span', {
                className: 'dshx-det dshx-det-' + item.determinism.level,
                title: item.determinism.hint + (item.determinism.note ? '（' + item.determinism.note + '）' : ''),
              }, item.determinism.label) : null,
              h('span', { className: 'dshx-meta' },
                item.chars + ' 字符 · 观测 ' + (item.seen || 0) + ' 次 · ' + stamp(item.at) +
                (item.truncated ? ' · 已截断' : '') +
                (item.determinism && item.determinism.note ? ' · ' + item.determinism.note : '')),
              h('span', { className: 'dshx-badge' + (changed ? ' dshx-badgeChanged' : '') },
                changed ? '已改写' : '未改写'),
              h('select', {
                className: 'dshx-select',
                value: draft.mode,
                'aria-label': item.kind + ' 的处理方式',
                onChange: (e) => setDraft(item.kind, { mode: e.target.value }),
              }, MODES.map((m) => h('option', { key: m.value, value: m.value }, m.label)))),

            h('div', { className: 'dshx-pane' },
              h('div', { className: 'dshx-paneLabel' }, '① 原始注入（本次观测，只读）'),
              h('textarea', {
                className: 'dshx-textarea',
                value: item.observed || '',
                disabled: true,
                readOnly: true,
                spellCheck: false,
                rows: rowsFor(item.observed, 8),
                'aria-label': item.kind + ' 的原始内容',
              })),

            h('div', { className: 'dshx-pane' },
              h('div', { className: 'dshx-paneLabel' },
                editable ? '② 我改成（可编辑）' : '② 我改成（当前不改，切到「替换/追加」后可编辑）'),
              h('textarea', {
                className: 'dshx-textarea',
                value: draft.text,
                disabled: !editable,
                spellCheck: false,
                rows: rowsFor(draft.text, 6),
                'aria-label': item.kind + ' 的改写内容',
                onChange: (e) => setDraft(item.kind, { text: e.target.value }),
              })),

            h('div', { className: 'dshx-pane' },
              h('div', { className: 'dshx-paneLabel' }, '③ 生效结果'),
              h('p', { className: 'dshx-hint' }, effectiveHint(item, draft))));
        });

        return h('li', { className: 'dshx-card' + (open ? ' dshx-cardOpen' : '') },
          h('button', {
            type: 'button',
            className: 'dshx-header',
            'aria-expanded': open,
            'aria-label': (open ? '收起' : '展开') + '上下文注入拦截器设置',
            onClick: () => { setOpen(!open); if (!open && state === null) load(); },
          },
            h('span', { className: 'dshx-headText' },
              h('span', { className: 'dshx-name' }, '上下文注入拦截器'),
              h('span', { className: 'dshx-description' },
                '看有哪些注入环节、原本注入什么、你把它改成了什么。')),
            dirty ? h('span', { className: 'dshx-pending' }, '未保存') : null,
            h('span', { className: 'dshx-chevron' + (open ? ' dshx-chevronOpen' : '') }, chevronIcon)),
          open ? h('div', { className: 'dshx-body' },
            h('div', { className: 'dshx-toolbar' },
              h('p', { className: 'dshx-toolbarText' },
                kinds.length === 0
                  ? '还没有观测到注入。开一个新会话（或发一条消息）后回来刷新。'
                  : '共 ' + kinds.length + ' 个环节 · 合计 ' + totals.chars + ' 字符 · 已改写 ' + totals.changed + ' 项'),
              h('button', {
                type: 'button',
                className: 'dshx-btn dshx-discard',
                disabled: busy,
                onClick: load,
              }, '刷新')),
            h('p', { className: 'dshx-hint' },
              '标注说明：固定 = 每次会话一致；随工作区变 = 换目录/权限就变；随时间变 = 时间戳每次不同；' +
              '随记忆增长 = 每轮累积重发；按事件触发 = 只在对应事件发生时才出现。'),
            body,
            h('div', { className: 'dshx-footer' },
              statusText ? h('p', { className: 'dshx-status ' + (failed ? 'dshx-failed' : 'dshx-ok'), role: 'status' }, statusText) : null,
              h('button', {
                type: 'button',
                className: 'dshx-btn dshx-discard',
                disabled: !dirty || busy,
                onClick: discard,
              }, '放弃'),
              h('button', {
                type: 'button',
                className: 'dshx-btn dshx-save',
                disabled: !dirty || busy,
                onClick: save,
              }, busy ? '保存中…' : '保存'))) : null);
      }
      return InterceptorCard;
    }

    exports.name = 'dsh-ctx-interceptor';
    exports.inject = ['slots'];

    exports.apply = function apply(ctx) {
      const slots = ctx.get('slots');
      if (!slots) return;
      const Card = makeCard();
      ctx.slots.inject('settings.plugin.item', () => slots.register({
        name: 'settings.plugin.item',
        key: 'ctx-interceptor',
        id: 'ctx-interceptor-settings',
        order: 160,
        label: () => '上下文注入拦截器',
      }, Card));
    };

    return module.exports;
  },
});

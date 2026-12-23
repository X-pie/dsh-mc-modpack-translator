window.__ModuleLoader__.load({
  id: '@local/dsh-mc-modpack-translator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const LABELS = {
      quests: 'FTB 任务',
      lang: '语言文件',
      patchouli: 'Patchouli 手册',
      kubejs: 'KubeJS 语言',
      fancymenu: 'FancyMenu',
      tips: '加载提示',
      mods: '模组 Jar 语言/数据',
      configjson: '配置 JSON',
      kubejsui: 'KubeJS 自定义 UI',
      vaultpatcher: 'VaultPatcher',
      vphardcoded: 'VaultPatcher 自动生成',
      tooltips: 'KubeJS Tooltip 自动生成',
    }
    const STYLE = {
      page: {
        maxWidth: 980,
        padding: '24px 28px 48px',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-base)',
      },
      title: { fontSize: 22, fontWeight: 600, margin: '0 0 6px' },
      sub: { color: 'var(--dsw-alias-label-secondary)', fontSize: 13, margin: '0 0 20px', lineHeight: 1.6 },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        borderRadius: 10,
        padding: 18,
        marginBottom: 16,
      },
      label: { display: 'block', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 6 },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '9px 11px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      row: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 14 },
      button: (primary) => ({
        padding: '8px 15px',
        borderRadius: 7,
        border: primary ? '1px solid transparent' : '1px solid var(--dsw-alias-border-l2)',
        background: primary ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-layer-2)',
        color: primary ? 'white' : 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        font: 'inherit',
        fontWeight: 500,
      }),
      hint: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, marginTop: 10, lineHeight: 1.6 },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13, marginTop: 12 },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 13, marginTop: 12 },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
      th: { textAlign: 'left', padding: '7px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 },
      td: { padding: '7px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
      num: { textAlign: 'right', padding: '7px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
    }

    function readSaved() {
      try {
        return {
          modpackDir: window.localStorage.getItem('mc-translator.modpackDir') || '',
          workDir: window.localStorage.getItem('mc-translator.workDir') || '',
        }
      } catch {
        return { modpackDir: '', workDir: '' }
      }
    }

    function saveSaved(modpackDir, workDir) {
      try {
        window.localStorage.setItem('mc-translator.modpackDir', modpackDir)
        window.localStorage.setItem('mc-translator.workDir', workDir)
      } catch {
        // localStorage can be unavailable in private/embedded contexts.
      }
    }

    function summarize(data) {
      if (!data) return null
      return h('div', { style: { marginTop: 18 } },
        h('div', { style: { fontSize: 13, lineHeight: 1.8 } },
          '已缓存 ' + Number(data.totals?.cached || 0).toLocaleString() +
          ' / ' + Number(data.totals?.unique || 0).toLocaleString() +
          ' 条，待翻译 ' + Number(data.totals?.missing || 0).toLocaleString() + ' 条。'
        ),
        h('table', { style: { ...STYLE.table, marginTop: 12 } },
          h('thead', null, h('tr', null,
            h('th', { style: STYLE.th }, '通道'),
            h('th', { style: { ...STYLE.th, textAlign: 'right' } }, '文件'),
            h('th', { style: { ...STYLE.th, textAlign: 'right' } }, '已缓存'),
            h('th', { style: { ...STYLE.th, textAlign: 'right' } }, '待翻译')
          )),
          h('tbody', null, Object.keys(LABELS).filter((key) => data.channels?.[key]).map((key) => {
            const row = data.channels[key]
            return h('tr', { key },
              h('td', { style: STYLE.td }, LABELS[key]),
              h('td', { style: STYLE.num }, Number(row.files || 0).toLocaleString()),
              h('td', { style: STYLE.num }, Number(row.cached || 0).toLocaleString()),
              h('td', { style: STYLE.num }, Number(row.missing || 0).toLocaleString())
            )
          }))
        )
      )
    }

    function McTranslatorPanel() {
      const saved = readSaved()
      const [modpackDir, setModpackDir] = React.useState(saved.modpackDir)
      const [workDir, setWorkDir] = React.useState(saved.workDir)
      const [batch, setBatch] = React.useState('300')
      const [busy, setBusy] = React.useState('')
      const [data, setData] = React.useState(null)
      const [message, setMessage] = React.useState('')
      const [error, setError] = React.useState('')

      async function run(action) {
        const path = modpackDir.trim()
        if (path === '') {
          setError('请先填写整合包实例目录')
          return
        }
        saveSaved(path, workDir.trim())
        setBusy(action)
        setError('')
        setMessage('')
        try {
          const response = await fetch('/mc-modpack-translator/' + action, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              modpackDir: path,
              workDir: workDir.trim() || undefined,
              maxStrings: Number(batch) || 300,
            }),
          })
          const payload = await response.json()
          if (!response.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + response.status))
          if (action === 'status') {
            setData(payload)
            setMessage('扫描完成')
          } else if (action === 'translate') {
            setMessage('已翻译 ' + Number(payload.translated || 0).toLocaleString() + ' 条，剩余 ' +
              Number(payload.remaining || 0).toLocaleString() + ' 条。可继续点击“翻译一批”直到剩余为 0。')
          } else {
            setMessage('构建完成：' + (payload.zip?.file || payload.outDir || '已完成'))
            if (payload.channels) {
              setData({ totals: {}, channels: {}, ...(data || {}) })
            }
          }
        } catch (failure) {
          setError(String(failure?.message || failure))
        } finally {
          setBusy('')
        }
      }

      return h('div', { style: STYLE.page },
        h('h1', { style: STYLE.title }, 'Minecraft 整合包翻译'),
        h('p', { style: STYLE.sub },
          '扫描实例里的任务、语言文件、模组 jar、KubeJS 自定义 UI、VaultPatcher 和配置 JSON；翻译结果写入缓存，最后生成可导入启动器的完整 zip。'
        ),
        h('div', { style: STYLE.card },
          h('label', { style: STYLE.label, htmlFor: 'mc-modpack-dir' }, '整合包实例目录'),
          h('input', {
            id: 'mc-modpack-dir',
            style: STYLE.input,
            value: modpackDir,
            spellCheck: false,
            placeholder: '例如 D:\\mc\\xioux\\.minecraft\\versions\\Linggango',
            onChange: (event) => setModpackDir(event.target.value),
          }),
          h('label', { style: { ...STYLE.label, marginTop: 12 }, htmlFor: 'mc-work-dir' }, '翻译记忆工作目录（可选）'),
          h('input', {
            id: 'mc-work-dir',
            style: STYLE.input,
            value: workDir,
            spellCheck: false,
            placeholder: '留空则使用 实例目录\\.dsh-mc-translator',
            onChange: (event) => setWorkDir(event.target.value),
          }),
          h('div', { style: STYLE.row },
            h('button', { type: 'button', style: STYLE.button(false), disabled: busy !== '', onClick: () => run('status') },
              busy === 'status' ? '扫描中…' : '扫描进度'),
            h('button', { type: 'button', style: STYLE.button(false), disabled: busy !== '', onClick: () => run('translate') },
              busy === 'translate' ? '翻译中…' : '翻译一批'),
            h('input', {
              style: { ...STYLE.input, width: 86 },
              type: 'number',
              min: 1,
              max: 2000,
              value: batch,
              'aria-label': '每批翻译数量',
              onChange: (event) => setBatch(event.target.value),
            }),
            h('button', { type: 'button', style: STYLE.button(true), disabled: busy !== '', onClick: () => run('build') },
              busy === 'build' ? '构建中…' : '构建完整 ZIP')
          ),
          h('div', { style: STYLE.hint },
            '“扫描进度”只读；“翻译一批”会调用机器翻译并写入缓存；“构建完整 ZIP”会复制 overrides 并打包。'
          ),
          error !== '' ? h('div', { style: STYLE.error, role: 'alert' }, error) : null,
          message !== '' ? h('div', { style: STYLE.ok }, message) : null
        ),
        data ? h('div', { style: STYLE.card }, summarize(data)) : null
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mc-modpack-translator',
          order: 80,
          label: () => 'Minecraft 翻译',
        }, McTranslatorPanel))
      },
    }
  },
})

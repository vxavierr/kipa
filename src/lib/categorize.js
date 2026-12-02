// Classificador local e determinístico. Trocar por outro é mexer só em classify().
(function (root) {
  const CATEGORIES = [
    { id: 'ia', name: 'IA e agentes', color: '#8b7cf6',
      kw: ['ai', 'ia', 'llm', 'llms', 'gpt', 'chatgpt', 'claude', 'gemini', 'grok', 'openai', 'anthropic', 'codex', 'agent', 'agents', 'agente', 'agentes', 'prompt', 'prompts', 'mcp', 'rag', 'modelo', 'modelos', 'model', 'models', 'inteligência artificial', 'fine-tuning', 'skill', 'skills', 'cursor', 'copilot', 'tokens', 'inference'] },
    { id: 'dev', name: 'Código', color: '#4fb3a5',
      kw: ['github', 'repo', 'open source', 'open-source', 'código', 'code', 'coding', 'api', 'sdk', 'rust', 'typescript', 'javascript', 'python', 'react', 'cli', 'terminal', 'linux', 'deploy', 'framework', 'bug', 'npm', 'docker', 'backend', 'frontend', 'database', 'postgres', 'supabase', 'vercel', 'programar', 'dev', 'devs', 'hyprland', 'neovim'],
      domains: ['github.com', 'gitlab.com', 'npmjs.com', 'crates.io'] },
    { id: 'design', name: 'Design', color: '#e58a5a',
      kw: ['design', 'designer', 'ui', 'ux', 'figma', 'tipografia', 'typography', 'layout', 'landing', 'interface', 'logo', 'brand', 'branding', 'paleta', 'font', 'fonte', 'fonts', 'ícone', 'icons', 'ilustração', 'illustration', 'portfolio', 'website', 'site'],
      domains: ['figma.com', 'dribbble.com', 'behance.net'] },
    { id: 'motion', name: 'Motion e vídeo', color: '#d96a9a',
      kw: ['animation', 'animações', 'animação', 'animate', 'motion', 'shader', 'shaders', 'transition', 'transição', '3d', 'vídeo', 'video', 'vídeos', 'after effects', 'rive', 'lottie', 'webgl', 'three.js', 'gsap', 'microinteração', 'remotion', 'edit', 'render'],
      domains: ['youtube.com', 'youtu.be', 'vimeo.com'] },
    { id: 'negocio', name: 'Negócio', color: '#d9b24a',
      kw: ['marketing', 'ads', 'anúncio', 'anúncios', 'tráfego', 'vendas', 'sales', 'cliente', 'clientes', 'growth', 'startup', 'startups', 'revenue', 'mrr', 'arr', 'saas', 'copy', 'copywriting', 'funil', 'lançamento', 'launch', 'meta ads', 'google ads', 'negócio', 'business', 'founder', 'pricing', 'conversão', 'leads'] },
    { id: 'ferramentas', name: 'Ferramentas', color: '#5a9be5',
      kw: ['tool', 'tools', 'ferramenta', 'ferramentas', 'app', 'apps', 'workflow', 'produtividade', 'productivity', 'notion', 'obsidian', 'automação', 'automation', 'setup', 'extensão', 'extension', 'plugin', 'atalho', 'template', 'templates'] },
    { id: 'vida', name: 'Vida', color: '#7fb069',
      kw: ['hábito', 'hábitos', 'disciplina', 'mindset', 'livro', 'livros', 'book', 'books', 'saúde', 'treino', 'dinheiro', 'investimento', 'filosofia', 'sono', 'foco', 'vida', 'life', 'música', 'music'] },
    { id: 'outros', name: 'Outros', color: '#8a8a93', kw: [] },
  ];

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const RX = CATEGORIES.map((c) =>
    c.kw.length ? new RegExp('(?<![\\p{L}\\p{N}])(' + c.kw.map(esc).join('|') + ')(?![\\p{L}\\p{N}])', 'giu') : null
  );

  function hostOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }

  function classify(t) {
    const hay = [t.text || '', t.quoted ? t.quoted.text || '' : ''].join(' \n ').toLowerCase();
    const hosts = (t.links || []).map(hostOf);
    let best = 'outros';
    let bestScore = 0;
    CATEGORIES.forEach((c, i) => {
      let score = 0;
      if (RX[i]) {
        const found = new Set();
        for (const m of hay.matchAll(RX[i])) found.add(m[1]);
        score += found.size;
      }
      if (c.domains) for (const h of hosts) if (c.domains.some((d) => h === d || h.endsWith('.' + d))) score += 2;
      if (score > bestScore) { best = c.id; bestScore = score; }
    });
    return best;
  }

  const api = { CATEGORIES, classify };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.XSCCat = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

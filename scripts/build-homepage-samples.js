// Rebuild the homepage's document links from their readable Markdown sources.
const fs = require('fs');
const path = require('path');
const { buildUrl } = require('../cli/lib/url');

const root = path.resolve(__dirname, '..');
const directory = path.join(root, 'public/homepage/examples');
const samples = JSON.parse(fs.readFileSync(path.join(directory, 'samples.json'), 'utf8'));
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const icon = '<svg class="learn-item-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="m10 14 11-11"/></svg>';

const FORMAT_CLASSES = {
  text: 'hg-fmt-text',
  code: 'hg-fmt-code',
  spreadsheets: 'hg-fmt-sheets',
  charts: 'hg-fmt-charts',
  slides: 'hg-fmt-slides',
  diagrams: 'hg-fmt-diagrams',
  forms: 'hg-fmt-forms',
  widgets: 'hg-fmt-widgets',
  'HTML widgets': 'hg-fmt-widgets',
  math: 'hg-fmt-math',
};

const WHY_SAMPLE_GROUPS = [
  {
    label: 'Learn to tell your agent what you want:',
    items: [
      {
        source: 'queue-refactor-options.md',
        background: '#F1F5FA',
        formats: ['text', 'diagrams', 'code', 'spreadsheets', 'forms'],
        promptHtml: 'Compare the three ways to fix our webhook timeouts in a sdoc with a <span class="hg-fmt hg-fmt-diagrams">diagram</span>, sample <span class="hg-fmt hg-fmt-code">code</span>, a cost <span class="hg-fmt hg-fmt-sheets">spreadsheet</span>, and a <span class="hg-fmt hg-fmt-forms">form</span> so I can pick which approach and endpoints you migrate first.',
      },
      {
        source: 'design-options-review.md',
        background: '#FAF5F7',
        formats: ['text', 'HTML widgets', 'forms'],
        promptHtml: 'Build three onboarding card designs in a sdoc as an <span class="hg-fmt hg-fmt-widgets">HTML widget</span> with a <span class="hg-fmt hg-fmt-forms">feedback form</span> so I can click through them and tell you which one to code up.',
      },
    ],
  },
  {
    label: 'Or let your agent figure it out:',
    items: [
      {
        source: 'hiring-runway-model.md',
        background: '#F7F5EE',
        formats: ['text', 'HTML widgets', 'spreadsheets', 'charts'],
        promptHtml: 'Model whether we can afford two senior engineers right now in a sdoc where I can tweak growth and burn assumptions myself.',
      },
      {
        source: 'auth-flow-walkthrough.md',
        background: '#F5F3FA',
        formats: ['text', 'slides', 'diagrams', 'code'],
        promptHtml: 'Turn what we just figured out about OAuth token refresh into a short visual sdoc I can share with the team.',
      },
    ],
  },
];

function renderFormats(formats) {
  if (!Array.isArray(formats) || !formats.length) return '';
  const dots = formats.map(fmt => {
    const cls = FORMAT_CLASSES[fmt] || 'hg-fmt-text';
    return `<span class="hg-fmt-dot ${cls}"></span>`;
  }).join('');
  const words = formats.map(fmt => {
    const cls = FORMAT_CLASSES[fmt] || 'hg-fmt-text';
    return `<span class="hg-fmt ${cls}">${escape(fmt)}</span>`;
  }).join('<span class="hg-fmt-sep">&middot;</span>');
  return `\n                <span class="learn-item-formats" aria-label="Formats: ${escape(formats.join(', '))}"><span class="learn-item-dots" aria-hidden="true">${dots}</span><span class="learn-item-words" aria-hidden="true">${words}</span></span>`;
}

function renderWhyGroupItems(items) {
  return items.map(sample => {
    const url = buildUrl(fs.readFileSync(path.join(directory, sample.source), 'utf8'), { url: '/docs' }).replace('/docs/#', '/docs#');
    const formatsHtml = renderFormats(sample.formats);
    return `                  <a class="learn-item" data-why-sample="${escape(sample.source)}" href="${escape(url)}" style="--sample-background: ${escape(sample.background)}" target="_blank" rel="noopener">
                    <span class="learn-item-content">
                      <span class="learn-item-prompt">&ldquo;${sample.promptHtml}&rdquo;</span>${formatsHtml}
                    </span>
                    ${icon}
                  </a>`;
  }).join('\n');
}

function renderWhySamples() {
  return {
    explicit: renderWhyGroupItems(WHY_SAMPLE_GROUPS[0].items),
    open: renderWhyGroupItems(WHY_SAMPLE_GROUPS[1].items),
  };
}

function renderSamples() {
  const headings = { Engineering: 'For engineers:', Science: 'For scientists:', Finance: 'For financiers:', Mathematics: 'For mathematicians:' };
  return ['Engineering', 'Science', 'Finance', 'Mathematics'].map(category => {
    const links = samples.filter(sample => sample.category === category).map(sample => {
      const url = sample.url || buildUrl(fs.readFileSync(path.join(directory, sample.source), 'utf8'), { url: '/docs' }).replace('/docs/#', '/docs#');
      const style = sample.standardStyle ? ' data-sample-standard' : ` style="--sample-background: ${escape(sample.background)}"`;
      const formatsHtml = renderFormats(sample.formats);
      return `            <a class="learn-item" data-sample="${escape(sample.source || sample.title)}" href="${escape(url)}"${style} target="_blank" rel="noopener">
              <span class="learn-item-content">
                <span class="learn-item-prompt">&ldquo;${escape(sample.prompt)}&rdquo;</span>${formatsHtml}
              </span>
              ${icon}
            </a>`;
    }).join('\n');
    return `          <div class="sample-group" role="group" aria-labelledby="samples-${category.toLowerCase()}">
            <h3 class="sample-group-heading" id="samples-${category.toLowerCase()}">${headings[category]}</h3>
${links}
          </div>`;
  }).join('\n\n');
}

if (require.main === module) {
  const rendered = `<!-- sample-links:start -->\n${renderSamples()}\n          <!-- sample-links:end -->`;
  const why = renderWhySamples();
  const renderedExplicit = `<!-- why-samples-explicit:start -->\n${why.explicit}\n                  <!-- why-samples-explicit:end -->`;
  const renderedOpen = `<!-- why-samples-open:start -->\n${why.open}\n                  <!-- why-samples-open:end -->`;
  for (const rel of ['public/homepage-next.html', 'public/homepage-grid.html']) {
    const file = path.join(root, rel);
    let html = fs.readFileSync(file, 'utf8');
    html = html.replace(/<!-- sample-links:start -->[\s\S]*?<!-- sample-links:end -->/, rendered);
    if (html.includes('<!-- why-samples-explicit:start -->')) {
      html = html.replace(/<!-- why-samples-explicit:start -->[\s\S]*?<!-- why-samples-explicit:end -->/, renderedExplicit);
    }
    if (html.includes('<!-- why-samples-open:start -->')) {
      html = html.replace(/<!-- why-samples-open:start -->[\s\S]*?<!-- why-samples-open:end -->/, renderedOpen);
    }
    fs.writeFileSync(file, html);
  }
}

module.exports = { renderSamples, renderWhySamples };

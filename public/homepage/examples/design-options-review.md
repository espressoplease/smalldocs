---
title: Review - three onboarding card options
styles:
  background: "#FAF5F7"
  color: "#261B22"
  h2:
    color: "#7A3656"
  blocks:
    background: "#F2E6EC"
    color: "#261B22"
---

# Review: three onboarding card options

We are replacing the current setup checklist with a lighter first-run card. Before building it in the app, test the three candidate layouts below and record your pick in the feedback form.

This is an illustrative product review showing a blended SmallDoc: a live runnable HTML widget (`sdoc-app`) paired with an interactive feedback form.

## Interactive prototype

Switch between the three options below, toggle between **Compact** and **Guided** copy density, and test the primary action state directly inside this document.

~~~sdoc-app
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Onboarding card options</title>
  <style>
    body { padding: 14px; background: #ffffff; color: #1b1815; font-family: Inter, system-ui, sans-serif; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 14px; }
    .tabs { display: inline-flex; flex-wrap: wrap; gap: 6px; }
    .tab {
      border: 1px solid #ddd4d9; background: #faf5f7; color: #4a3b44;
      border-radius: 999px; padding: 6px 12px; font-size: 13px; font-weight: 500; cursor: pointer;
    }
    .tab[aria-selected="true"] { background: #2563eb; border-color: #2563eb; color: #ffffff; }
    .toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: #56504a; cursor: pointer; }
    .stage {
      border: 1px solid #e7dfe4; border-radius: 14px; padding: 18px;
      background: #fcfafb;
    }
    .eyebrow { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: #7a3656; margin-bottom: 6px; }
    .card-title { font-size: 18px; font-weight: 600; margin: 0 0 6px; color: #1b1815; }
    .card-copy { font-size: 14px; line-height: 1.5; color: #56504a; margin: 0 0 14px; }
    .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .step { background: #ffffff; border: 1px solid #e7dfe4; border-radius: 10px; padding: 10px 12px; font-size: 13px; }
    .step strong { display: block; font-size: 13px; margin-bottom: 2px; color: #1b1815; }
    .step span { color: #56504a; font-size: 12px; }
    .cmd {
      font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12.5px;
      background: #1b1815; color: #f6f4f1; padding: 10px 12px; border-radius: 8px;
      margin-bottom: 14px; overflow-x: auto;
    }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .btn-primary {
      border: none; border-radius: 8px; background: #2563eb; color: #ffffff;
      padding: 8px 14px; font-size: 13.5px; font-weight: 500; cursor: pointer;
    }
    .btn-ghost {
      border: 1px solid #d7cfd4; border-radius: 8px; background: #ffffff; color: #1b1815;
      padding: 8px 12px; font-size: 13.5px; cursor: pointer;
    }
    .status { font-size: 12.5px; color: #15803d; min-height: 18px; }
  </style>
</head>
<body>
  <div class="bar">
    <div class="tabs" role="tablist" aria-label="Onboarding options">
      <button class="tab" role="tab" data-opt="a" aria-selected="true">Option A: 3-step strip</button>
      <button class="tab" role="tab" data-opt="b" aria-selected="false">Option B: Command first</button>
      <button class="tab" role="tab" data-opt="c" aria-selected="false">Option C: Single CTA</button>
    </div>
    <label class="toggle"><input id="guided" type="checkbox" checked> Guided copy</label>
  </div>

  <div class="stage" id="stage"></div>

  <script>
    const options = {
      a: {
        eyebrow: 'Option A - Horizontal checklist',
        title: 'Connect your agent in three quick steps',
        shortCopy: 'Install the CLI, sign in, and open your first document.',
        longCopy: 'Install the CLI, sign in once, and ask your coding agent to create your first shared SmallDoc.',
        body: '<div class="steps">'
          + '<div class="step"><strong>1. Install CLI</strong><span>Zero dependencies via npm.</span></div>'
          + '<div class="step"><strong>2. Sign in</strong><span>Encrypted Cloud sync.</span></div>'
          + '<div class="step"><strong>3. Prompt agent</strong><span>"sdoc me a summary"</span></div>'
          + '</div>',
        cta: 'Start step 1',
        secondary: 'Skip for now'
      },
      b: {
        eyebrow: 'Option B - Terminal-native prompt',
        title: 'Paste one setup prompt into your coding agent',
        shortCopy: 'Let Claude Code, Codex, or Cursor run the install for you.',
        longCopy: 'Copy one prompt into Claude Code, Codex, or Cursor. Your agent installs sdoc, checks auth, and opens a test doc.',
        body: '<div class="cmd">Install SmallDocs CLI and open a test document in my browser.</div>',
        cta: 'Copy agent prompt',
        secondary: 'Manual install'
      },
      c: {
        eyebrow: 'Option C - Minimal focus',
        title: 'Open your first SmallDoc',
        shortCopy: 'Start with a live example or connect your agent.',
        longCopy: 'Start by opening a live multi-format example in your browser, or connect your coding agent directly.',
        body: '',
        cta: 'Connect my agent',
        secondary: 'Browse sample docs'
      }
    };

    let current = 'a';
    let clicks = 0;
    const stage = document.getElementById('stage');
    const guided = document.getElementById('guided');
    const tabs = Array.from(document.querySelectorAll('.tab'));

    function render() {
      const o = options[current];
      const copy = guided.checked ? o.longCopy : o.shortCopy;
      stage.innerHTML = ''
        + '<div class="eyebrow">' + o.eyebrow + '</div>'
        + '<h3 class="card-title">' + o.title + '</h3>'
        + '<p class="card-copy">' + copy + '</p>'
        + o.body
        + '<div class="actions">'
        + '<button type="button" class="btn-primary" id="primaryBtn">' + o.cta + '</button>'
        + '<button type="button" class="btn-ghost" id="secondaryBtn">' + o.secondary + '</button>'
        + '<span class="status" id="status"></span>'
        + '</div>';
      document.getElementById('primaryBtn').addEventListener('click', () => {
        clicks++;
        document.getElementById('status').textContent = 'Tested "' + o.cta + '" (' + clicks + ')';
      });
      document.getElementById('secondaryBtn').addEventListener('click', () => {
        document.getElementById('status').textContent = 'Clicked "' + o.secondary + '"';
      });
    }

    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        current = tab.dataset.opt;
        tabs.forEach(t => t.setAttribute('aria-selected', String(t === tab)));
        render();
      });
    });
    guided.addEventListener('change', render);
    render();
  </script>
</body>
</html>
~~~

## Feedback form

Pick the option to build next and leave any copy or layout notes. In SmallDocs Cloud or `sdoc feedback`, your selection writes directly back into this file for your agent to act on.

~~~form
id: onboarding-design-review
fields:
  - name: winner
    type: radio
    label: Which option should we ship?
    options: ["Option A: 3-step strip", "Option B: Command first", "Option C: Single CTA"]
    required: true
    default: "Option B: Command first"

  - name: copy_density
    type: radio
    label: Preferred copy length
    options: [Guided copy, Compact copy]
    default: Compact copy

  - name: tweaks
    type: checkbox
    label: Adjustments before implementation
    options: [Show agent logos next to prompt, Add mobile preview check, Keep manual install link visible]
    default: [Keep manual install link visible]

  - name: notes
    type: textarea
    label: Notes for the agent
    rows: 3
    placeholder: "Tell the agent what to keep, cut, or combine from the three options..."

buttons:
  - name: send_pick
    label: Send my pick
    help: "Records your selected option and notes inside this document."
~~~

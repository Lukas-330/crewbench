// No AI and no Studio: scripted agents, so people can see how the crew works before setting anything up.
const nap = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('Stopped.')); }, { once: true }); });
export async function runPractice({ settings, prompt, toolbox, signal, onText }) {
  const ms = settings.practiceMs ?? 1500, use = async (n, a) => { const r = await toolbox.call(n, a); if (r.isError) throw new Error(r.content[0].text); return r; };
  await nap(ms, signal);
  if (toolbox.lead) {
    const want = (/<request>\n([\s\S]*?)\n<\/request>/.exec(prompt)?.[1] || 'your idea').slice(0, 60);
    await use('write_note', { key: 'Shared names', text: 'Remote: ReplicatedStorage.Remotes.Collect\nAttribute on players: Coins' }); await nap(ms, signal);
    await use('plan_tasks', { tasks: [
      { title: 'Script the core loop', detail: `Practice task for: ${want}`, role: 'scripter' }, { title: 'Block out the map', detail: `Practice task for: ${want}`, role: 'world' },
      { title: 'Add the coin counter', detail: 'Practice task', role: 'interface', after: [0] }, { title: 'Playtest it', detail: 'Practice task', role: 'tester', after: [0, 1, 2] }] });
    return 'Practice run: I split that into four tasks and wrote down the shared names. Nothing in your place is touched. Connect Claude or a local model in Settings for real work.';
  }
  if (toolbox.check) {
    for (let from = 0, more; from !== null; from = more ? Number(more[1]) : null) more = /Still to read: .* with from (\d+)/.exec((await use('read_changes', { from })).content[0].text);
    await nap(ms, signal); const s = toolbox.link.state, maker = s.members[s.agents[toolbox.task.lastAgent]?.memberId];
    // Nobody really looks here, so only other practice work can pass.
    if (maker?.engine === 'Practice') await use('decide', { verdict: 'approve', note: 'Practice check: nobody really looked at this.' });
    else await use('decide', { verdict: 'person', note: 'This Checker only practices, so it cannot judge real work. Look at it yourself, or choose Claude or a model for it in Settings.' });
    return '';
  }
  const t = toolbox.task; onText(`Looking at “${t.title}”`);
  await use('reserve_paths', { paths: [`Workspace.Practice_${t.id}`] }); await nap(ms, signal);
  onText('Working on it'); await nap(ms, signal);
  await use('finish_task', { summary: `Practice run of “${t.title}”. No real changes were made.` }); return '';
}

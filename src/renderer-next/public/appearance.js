// Run before first paint under the desktop window's script-src 'self' policy.
{
  const root = document.documentElement;
  root.classList.toggle('is-macos', Boolean(window.cogseed) && /Mac/i.test(navigator.platform));
  const theme = localStorage.getItem('cogseed.theme');
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.classList.toggle('dark', dark);
}

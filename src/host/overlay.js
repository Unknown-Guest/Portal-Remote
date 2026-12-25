const q = new URLSearchParams(location.search);
document.getElementById('who').textContent = `${q.get('name')} \u00b7 ${q.get('ip')}`;
document.getElementById('stop').onclick = () => window.bar.disconnect();

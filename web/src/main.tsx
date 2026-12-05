import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/design.css';
import './styles/additions.css';
import { Landing } from './screens/Landing.tsx';
import { Setup } from './screens/Setup.tsx';
import { Investigation } from './screens/Investigation.tsx';
import { Report } from './screens/Report.tsx';

function App() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onChange = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);
  const job = /^\/jobs\/([0-9a-f-]{36})(\/report)?\/?$/.exec(path);
  if (job) return job[2] ? <Report id={job[1]!} key={job[1]} /> : <Investigation id={job[1]!} key={job[1]} />;
  return path.startsWith('/setup') ? <Setup /> : <Landing />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

import { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import TopBar from './Ide/TopBar';
import FileExplorer from './Ide/FileExplorer';
import CodeWorkspace from './Ide/CodeWorkspace';
import TerminalConsole from './Ide/TerminalConsole';
import AIAuditorPanel from './Ide/AIAuditorPanel';
import SaveProjectModal from './SaveProjectModal';
import ProjectHistoryModal from './ProjectHistoryModal';
import { auditCodeWithAI, generateWorkspaceWithAI } from '../api/client';
import PushGitHubModal from './PushGitHubModal';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api/v1';
const API_ORIGIN = API_BASE.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
const WS_BASE = (import.meta.env.VITE_WS_URL || API_ORIGIN)
  .replace(/\/api\/v1\/?$/, '')
  .replace(/\/+$/, '')
  .replace(/^https:\/\//i, 'wss://')
  .replace(/^http:\/\//i, 'ws://');

const INITIAL_FILES = {};

const detectLanguage = (fileName) => {
  if (fileName.endsWith('.html')) return 'html';
  if (fileName.endsWith('.css')) return 'css';
  if (fileName.endsWith('.jsx')) return 'jsx';
  if (fileName.endsWith('.js')) return 'javascript';
  if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) return 'typescript';
  if (fileName.endsWith('.py')) return 'python';
  if (fileName.endsWith('.php')) return 'php';
  if (fileName.endsWith('.java')) return 'java';
  if (fileName.endsWith('.go')) return 'go';
  if (fileName.endsWith('.sql')) return 'sql';
  if (fileName.endsWith('.json')) return 'json';
  return 'plaintext';
};

const BACKEND_RUNNABLE_EXTS = ['.py', '.js', '.mjs', '.cjs', '.php', '.java', '.go', '.ts', '.tsx'];

const isBackendRunnable = (fileName) =>
  Boolean(fileName && BACKEND_RUNNABLE_EXTS.some((ext) => fileName.toLowerCase().endsWith(ext)));

const getRunDisplayCommand = (fileName) => {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.py')) return `python ${fileName}`;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return `node ${fileName}`;
  if (lower.endsWith('.php')) return `php ${fileName}`;
  if (lower.endsWith('.java')) return `javac ${fileName} && java ${fileName.replace(/\.java$/i, '')}`;
  if (lower.endsWith('.go')) return `go run ${fileName}`;
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return `tsx ${fileName}`;
  return fileName;
};

export default function IDE({ user, token, onLogout }) {
  const [files, setFiles] = useState(INITIAL_FILES);
  const [folders, setFolders] = useState([]);
  const [activeFile, setActiveFile] = useState(null);
  const [fixedCode, setFixedCode] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [activeTab, setActiveTab] = useState('editor');
  const [isAuditing, setIsAuditing] = useState(false);
  const [auditLog, setAuditLog] = useState('Click "Audit Code" to run AI inspection.');
  const [terminalOutput, setTerminalOutput] = useState('Interactive Terminal Ready.\n');
  const [isTerminalRunning, setIsTerminalRunning] = useState(false);
  const wsRef = useRef(null);
  const isRunningRef = useRef(false);

  // Saved Projects & History State
  const [currentProject, setCurrentProject] = useState(null);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [isGitHubModalOpen, setIsGitHubModalOpen] = useState(false);
  const [savedProjects, setSavedProjects] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const currentFileObj = activeFile ? files[activeFile] : null;

  const [isGenerating, setIsGenerating] = useState(false);
  const [chatMessages, setChatMessages] = useState([
    {
      role: 'assistant',
      content: 'Hi! Describe the React.js frontend or backend project (Python, Node.js, PHP, Java, Go) you want to build, then send follow-ups to refine or audit code.',
      files: []
    }
  ]);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.close();
      }
    };
  }, []);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const fetchSavedProjects = async () => {
    setLoadingHistory(true);
    try {
      const res = await fetch(`${API_BASE}/user-projects`, { headers: authHeaders });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      setSavedProjects(data.projects || []);
    } catch (err) {
      setTerminalOutput((prev) => prev + `\n[History Error] ${err.message}\n`);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleOpenHistoryModal = () => {
    setIsHistoryModalOpen(true);
    fetchSavedProjects();
  };

  const handleSaveProject = async (projectName, saveAsNew) => {
    const isUpdate = Boolean(currentProject && !saveAsNew);
    const url = isUpdate
      ? `${API_BASE}/user-projects/${currentProject.id}`
      : `${API_BASE}/user-projects`;

    const res = await fetch(url, {
      method: isUpdate ? 'PUT' : 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: projectName,
        files,
        folders,
        chat_messages: chatMessages,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Could not save project.');
    }

    setCurrentProject({ id: data.id, name: data.name });
    setTerminalOutput((prev) => prev + `\n> [Project Saved] "${data.name}" (${isUpdate ? 'Updated' : 'New'})\n`);
  };

  const handleLoadProjectFromHistory = async (projectId) => {
    try {
      const res = await fetch(`${API_BASE}/user-projects/${projectId}`, { headers: authHeaders });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || 'Failed to open project.');
      }

      const loadedFiles = data.files || {};
      const loadedFolders = data.folders || [];
      const loadedChat = data.chat_messages?.length
        ? data.chat_messages
        : [{ role: 'assistant', content: `Loaded project "${data.name}".`, files: [] }];

      setFiles(loadedFiles);
      setFolders(loadedFolders);
      setChatMessages(loadedChat);
      setCurrentProject({ id: data.id, name: data.name });
      setShowDiff(false);

      const fileKeys = Object.keys(loadedFiles);
      if (fileKeys.length > 0) {
        const hasReact = fileKeys.some((p) => p.endsWith('.jsx'));
        const firstFile =
          fileKeys.find((p) => p === 'App.jsx' || p === 'main.py' || p === 'index.html') || fileKeys[0];
        setActiveFile(firstFile);
        setActiveTab(loadedFiles['index.html'] || hasReact ? 'preview' : 'editor');
      } else {
        setActiveFile(null);
      }

      setIsHistoryModalOpen(false);
      setTerminalOutput((prev) => prev + `\n> [Project Loaded] "${data.name}"\n`);
    } catch (err) {
      setTerminalOutput((prev) => prev + `\n[Load Error] ${err.message}\n`);
    }
  };

  const handleDeleteProjectFromHistory = async (projectId, projectName) => {
    try {
      const res = await fetch(`${API_BASE}/user-projects/${projectId}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (res.ok) {
        setSavedProjects((prev) => prev.filter((p) => p.id !== projectId));
        if (currentProject?.id === projectId) {
          setCurrentProject(null);
        }
        setTerminalOutput((prev) => prev + `\n> [Project Deleted] "${projectName}"\n`);
      }
    } catch (err) {
      setTerminalOutput((prev) => prev + `\n[Delete Error] ${err.message}\n`);
    }
  };

  const handleClearChat = () => {
    setCurrentProject(null);
    setChatMessages([
      {
        role: 'assistant',
        content: 'Chat history cleared. Send a new prompt to start fresh or refine existing files.',
        files: []
      }
    ]);
  };

  const handleGenerateWorkspace = async (prompt) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;

    const isFreshStart = !chatMessages.some((m) => m.role === 'user');
    const userMsg = { role: 'user', content: trimmed };
    const updatedHistory = [...chatMessages, userMsg];
    setChatMessages(updatedHistory);
    setIsGenerating(true);

    try {
      const workspaceSnapshots = isFreshStart
        ? []
        : Object.entries(files).map(([path, fileObj]) => ({
            path,
            language: fileObj.language || detectLanguage(path),
            content: fileObj.content || ''
          }));

      const historyForApi = updatedHistory.map(({ role, content }) => ({ role, content }));

      const data = await generateWorkspaceWithAI(
        trimmed,
        isFreshStart ? [] : Object.keys(files),
        workspaceSnapshots,
        historyForApi
      );

      const newFiles = {};
      const newFolders = new Set(isFreshStart ? [] : folders);
      const createdPaths = [];

      data.files.forEach((f) => {
        newFiles[f.path] = {
          language: f.language || detectLanguage(f.path),
          content: f.content,
        };
        createdPaths.push(f.path);
        if (f.path.includes('/')) {
          const parts = f.path.split('/').slice(0, -1);
          let cur = '';
          parts.forEach((p) => {
            cur = cur ? `${cur}/${p}` : p;
            newFolders.add(cur);
          });
        }
      });

      const mergedFiles = isFreshStart ? newFiles : { ...files, ...newFiles };

      setFiles(mergedFiles);
      setFolders(Array.from(newFolders));
      setShowDiff(false);

      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data.summary || 'Project updated successfully!',
          files: createdPaths
        }
      ]);

      if (createdPaths.length > 0) {
        const hasReactApp = Object.keys(mergedFiles).some((p) => p.endsWith('.jsx'));
        const preferredFile =
          createdPaths.find((p) => p === 'App.jsx' || p === 'src/App.jsx' || p === 'main.py' || p === 'index.html') ||
          (!isFreshStart && mergedFiles[activeFile] ? activeFile : createdPaths[0]);
        setActiveFile(preferredFile);
        setActiveTab(mergedFiles['index.html'] || hasReactApp ? 'preview' : 'editor');
      }
      setTerminalOutput((prev) => prev + `\n> [AI Builder] Updated ${createdPaths.length} file(s): ${createdPaths.join(', ')}\n`);
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Error: ${err.message}`,
          isError: true,
          files: []
        }
      ]);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCodeChange = (newValue) => {
    if (!activeFile) return;
    setFiles((prev) => ({
      ...prev,
      [activeFile]: {
        ...prev[activeFile],
        content: newValue || ''
      }
    }));
  };

  const handleCreateFolder = (folderPath) => {
    const parts = folderPath.split('/').filter(Boolean);
    const pathsToAdd = [];
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      pathsToAdd.push(current);
    }
    setFolders((prev) => Array.from(new Set([...prev, ...pathsToAdd])));
  };

  const handleDeleteFolder = (folderPath) => {
    setFolders((prev) => prev.filter((f) => f !== folderPath && !f.startsWith(`${folderPath}/`)));
    const updatedFiles = { ...files };
    Object.keys(updatedFiles).forEach((path) => {
      if (path.startsWith(`${folderPath}/`)) {
        delete updatedFiles[path];
      }
    });
    setFiles(updatedFiles);
    if (!updatedFiles[activeFile]) {
      const remaining = Object.keys(updatedFiles);
      setActiveFile(remaining.length > 0 ? remaining[0] : null);
    }
  };

  const handleCreateFile = (filePath) => {
    if (filePath.includes('/')) {
      const folderPart = filePath.split('/').slice(0, -1).join('/');
      handleCreateFolder(folderPart);
    }
    if (files[filePath]) {
      setActiveFile(filePath);
      setActiveTab('editor');
      return;
    }
    const defaultComment = filePath.endsWith('.py') ? `# ${filePath}\n` : `// ${filePath}\n`;
    setFiles((prev) => ({
      ...prev,
      [filePath]: {
        language: detectLanguage(filePath),
        content: defaultComment
      }
    }));
    setActiveFile(filePath);
    setActiveTab('editor');
    setShowDiff(false);
  };

  const handleDeleteFile = (filePath) => {
    const updated = { ...files };
    delete updated[filePath];
    setFiles(updated);
    if (activeFile === filePath) {
      const remaining = Object.keys(updated);
      setActiveFile(remaining.length > 0 ? remaining[0] : null);
    }
  };

  const buildCombinedHTML = () => {
    const cssPart = Object.entries(files)
      .filter(([name]) => name.endsWith('.css'))
      .map(([, file]) => file.content)
      .join('\n');

    const jsxEntries = Object.entries(files).filter(([name]) => name.endsWith('.jsx'));

    if (jsxEntries.length > 0) {
      const sortedJsx = [...jsxEntries].sort(([a], [b]) => {
        const aIsApp = a.endsWith('App.jsx');
        const bIsApp = b.endsWith('App.jsx');
        if (aIsApp && !bIsApp) return 1;
        if (!aIsApp && bIsApp) return -1;
        return a.localeCompare(b);
      });

      const cleanedJsxCode = sortedJsx
        .map(([path, file], idx) => {
          const isAppFile = path.endsWith('App.jsx');
          const defaultVar = isAppFile ? '__AppDefaultExport__' : `__ModuleDefault_${idx}__`;
          const stripped = (file.content || '')
            .replace(/^\s*import\s+.*?from\s+['"].*?['"];?\s*$/gm, '')
            .replace(/^\s*import\s+['"].*?['"];?\s*$/gm, '')
            .replace(/export\s+default\s+function\s+/g, 'function ')
            .replace(/export\s+default\s+/g, `const ${defaultVar} = `)
            .replace(/export\s+(const|function|class)\s+/g, '$1 ');
          return `// --- ${path} ---\n${stripped}`;
        })
        .join('\n\n');

      return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script crossorigin src="https://unpkg.com/react@18/umd/react.development.js"><\/script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.development.js"><\/script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"><\/script>
  <style>${cssPart}</style>
</head>
<body>
  <div id="root"></div>
  <script>
    window.onerror = function(msg, url, line) {
      const root = document.getElementById('root');
      if (root) {
        root.innerHTML = '<div style="background:#450a0a;color:#fecaca;padding:12px;border-radius:8px;margin:12px;font-family:monospace;font-size:13px;"><strong>Preview Runtime Error:</strong> ' + msg + ' (Line ' + line + ')</div>';
      }
    };
  <\/script>
  <script type="text/babel">
    const { useState, useEffect, useRef, useMemo, useCallback } = React;
    ${cleanedJsxCode}

    const RootComponent = typeof App !== 'undefined'
      ? App
      : (typeof __AppDefaultExport__ !== 'undefined' ? __AppDefaultExport__ : null);

    if (RootComponent) {
      const root = ReactDOM.createRoot(document.getElementById('root'));
      root.render(<RootComponent />);
    } else {
      document.getElementById('root').innerHTML = '<p style="color:#f87171;padding:1rem;font-family:sans-serif;">No App component found in .jsx files.</p>';
    }
  <\/script>
</body>
</html>`;
    }

    const htmlPart = files['index.html']?.content || '';
    const jsPart = Object.entries(files)
      .filter(([name]) => name.endsWith('.js'))
      .map(([, file]) => file.content)
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>${cssPart}</style>
</head>
<body>
  ${htmlPart}
  <script>${jsPart}<\/script>
</body>
</html>`;
  };

  const handleDownloadZIP = async () => {
    const zip = new JSZip();
    Object.entries(files).forEach(([path, file]) => {
      zip.file(path, file.content);
    });
    zip.file('README.md', '# DevPilot AI Generated Project\n\nDownloaded via DevPilot Web IDE.');

    const content = await zip.generateAsync({ type: 'blob' });
    saveAs(content, `${currentProject?.name || 'devpilot_project'}.zip`);
  };

  const setRunningState = (val) => {
    isRunningRef.current = val;
    setIsTerminalRunning(val);
  };

  const runInteractiveProcess = (targetFileName) => {
    const fileToRun = targetFileName || (isBackendRunnable(activeFile) ? activeFile : null);
    if (!fileToRun || !files[fileToRun]) {
      setTerminalOutput((prev) => prev + `\n> Executable file not found: ${fileToRun || 'none'}\n`);
      return;
    }

    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.onerror = null;
      wsRef.current.close();
    }

    const allFilesMap = Object.fromEntries(
      Object.entries(files).map(([name, fileObj]) => [name, fileObj.content])
    );
    const fileCode = files[fileToRun].content;
    const fileLang = files[fileToRun].language || detectLanguage(fileToRun);

    let receivedAnyMessage = false;
    let fallbackRunning = false;

    const runHttpFallback = async () => {
      if (fallbackRunning) return;
      fallbackRunning = true;
      try {
        const res = await fetch(`${API_BASE}/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            code: fileCode,
            language: fileLang,
            active_file: fileToRun,
            files: allFilesMap,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setTerminalOutput((prev) => prev + `\n[Execute Error] ${data.detail || res.statusText}\n`);
          return;
        }
        if (data.output) setTerminalOutput((prev) => prev + data.output);
        if (data.error) setTerminalOutput((prev) => prev + `\n${data.error}\n`);
        setTerminalOutput((prev) => prev + `\n[Process exited with code 0]\n`);
      } catch (err) {
        setTerminalOutput((prev) => prev + `\n[Execute Fallback Error] ${err.message}\n`);
      } finally {
        setRunningState(false);
      }
    };

    setTerminalOutput((prev) => prev + `\n> ${getRunDisplayCommand(fileToRun)}\n`);
    setRunningState(true);

    const ws = new WebSocket(`${WS_BASE}/api/v1/ws/terminal`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'run',
        activeFile: fileToRun,
        code: fileCode,
        files: allFilesMap,
      }));
    };

    ws.onmessage = (event) => {
      receivedAnyMessage = true;
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'output' || msg.type === 'error') {
          setTerminalOutput((prev) => prev + msg.data);
        } else if (msg.type === 'exit') {
          setTerminalOutput((prev) => prev + msg.data);
          setRunningState(false);
          ws.close();
        }
      } catch {
        setTerminalOutput((prev) => prev + String(event.data));
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      runHttpFallback();
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (!receivedAnyMessage) {
        runHttpFallback();
      } else {
        setRunningState(false);
      }
    };
  };

  const handleTerminalInput = (text) => {
    setTerminalOutput((prev) => prev + `${text}\n`);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && isRunningRef.current) {
      wsRef.current.send(JSON.stringify({ type: 'stdin', data: text }));
      return;
    }

    const cmd = text.trim();
    if (cmd === 'clear' || cmd === 'cls') {
      setTerminalOutput('Interactive Terminal Ready.\n');
      return;
    }

    const pyMatch = cmd.match(/^python3?\s+(.+)$/i);
    const nodeMatch = cmd.match(/^node\s+(.+)$/i);
    const phpMatch = cmd.match(/^php\s+(.+)$/i);
    const javaMatch = cmd.match(/^java(?:c)?\s+(.+)$/i);
    const goMatch = cmd.match(/^go\s+run\s+(.+)$/i);
    const tsMatch = cmd.match(/^(?:tsx|ts-node|npx\s+tsx)\s+(.+)$/i);

    const matchedFile =
      (pyMatch && pyMatch[1].trim()) ||
      (nodeMatch && nodeMatch[1].trim()) ||
      (phpMatch && phpMatch[1].trim()) ||
      (tsMatch && tsMatch[1].trim()) ||
      (javaMatch && (javaMatch[1].trim().endsWith('.java') ? javaMatch[1].trim() : `${javaMatch[1].trim()}.java`)) ||
      (goMatch && goMatch[1].trim());

    if (matchedFile) {
      runInteractiveProcess(matchedFile);
    } else if (cmd) {
      setTerminalOutput(
        (prev) =>
          prev +
          `Command not recognized. Click "Run Code" or type: python main.py | node index.js | php index.php | java Main.java | go run main.go | clear\n`
      );
    }
  };

  const handleStopProcess = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'kill' }));
    }
  };

  const handleRunCode = async () => {
    if (activeFile && isBackendRunnable(activeFile)) {
      const isFrontendDomJs =
        activeFile.endsWith('.js') &&
        Boolean(files['index.html']) &&
        /document\.|window\./.test(files[activeFile]?.content || '');

      if (!isFrontendDomJs) {
        runInteractiveProcess(activeFile);
        return;
      }
    }

    const firstBackendFile = Object.keys(files).find(
      (f) => isBackendRunnable(f) && !(f.endsWith('.js') && files['index.html'])
    );
    if (firstBackendFile) {
      runInteractiveProcess(firstBackendFile);
      return;
    }

    const targetFile =
      activeFile && /\.(js|ts|tsx)$/i.test(activeFile)
        ? activeFile
        : 'main.js';
    const targetCode = files[targetFile]?.content || '';

    if (!targetCode) {
      setTerminalOutput((prev) => prev + `\n> No executable file selected.\n`);
      return;
    }

    const logs = [];
    const customConsole = {
      log: (...args) => logs.push(args.map((arg) => (typeof arg === 'object' ? JSON.stringify(arg) : String(arg))).join(' ')),
      warn: (...args) => logs.push('[WARN] ' + args.map((arg) => (typeof arg === 'object' ? JSON.stringify(arg) : String(arg))).join(' ')),
      error: (...args) => logs.push('[ERROR] ' + args.map((arg) => (typeof arg === 'object' ? JSON.stringify(arg) : String(arg))).join(' ')),
    };

    try {
      const execute = new Function('console', targetCode);
      execute(customConsole);

      const outputText = logs.length > 0 ? `\n${logs.join('\n')}` : '';
      setTerminalOutput((prev) => prev + `\n> Running ${targetFile}...${outputText}\n> Executed successfully.\n`);
    } catch (err) {
      setTerminalOutput((prev) => prev + `\n> Running ${targetFile}...\n[Runtime Error] ${err.message}\n`);
    }
  };

  const handleAudit = async () => {
    if (!currentFileObj || !activeFile) {
      setAuditLog('Please create or open a file first before running AI Audit.');
      return;
    }
    setIsAuditing(true);
    setAuditLog(`AI is inspecting ${activeFile} (${currentFileObj.language}) for syntax, logic, and security bugs...`);

    const result = await auditCodeWithAI(currentFileObj.content, currentFileObj.language);

    setFixedCode(result.fixed_code || currentFileObj.content);
    setAuditLog(result.explanation || 'AI Audit finished. Review changes in Split Diff View.');
    setShowDiff(true);
    setActiveTab('editor');
    setIsAuditing(false);
  };

  const handleAcceptFix = () => {
    if (fixedCode && activeFile) {
      handleCodeChange(fixedCode);
      setShowDiff(false);
      setAuditLog(`AI fixes applied to ${activeFile} successfully!`);
    }
  };

  return (
    <div className="h-screen w-screen bg-[#1e1e1e] text-gray-200 flex flex-col font-sans overflow-hidden">
      <TopBar
        onRunCode={handleRunCode}
        onOpenGitHubModal={() => setIsGitHubModalOpen(true)}
        onDownloadZIP={handleDownloadZIP}
        onOpenSaveModal={() => setIsSaveModalOpen(true)}
        currentProject={currentProject}
      />

      <div className="flex-1 flex overflow-hidden">
        <FileExplorer
          files={files}
          folders={folders}
          activeFile={activeFile}
          activeTab={activeTab}
          onSelectFile={(name) => {
            setActiveFile(name);
            setActiveTab('editor');
            setShowDiff(false);
          }}
          onCreateFile={handleCreateFile}
          onCreateFolder={handleCreateFolder}
          onDeleteFile={handleDeleteFile}
          onDeleteFolder={handleDeleteFolder}
          user={user}
          onOpenHistory={handleOpenHistoryModal}
          onLogout={onLogout}
        />

        <div className="flex-1 flex flex-col bg-[#1e1e1e]">
          <CodeWorkspace
            activeFile={activeFile}
            currentFileObj={currentFileObj}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            showDiff={showDiff}
            setShowDiff={setShowDiff}
            fixedCode={fixedCode}
            onCodeChange={handleCodeChange}
            onAcceptFix={handleAcceptFix}
            combinedHTML={buildCombinedHTML()}
          />

          <TerminalConsole
            output={terminalOutput}
            onClear={() => setTerminalOutput('Interactive Terminal Ready.\n')}
            onSendInput={handleTerminalInput}
            onStopProcess={handleStopProcess}
            isRunning={isTerminalRunning}
          />
        </div>

        <AIAuditorPanel
          activeFile={activeFile || 'file'}
          auditLog={auditLog}
          isAuditing={isAuditing}
          onAudit={handleAudit}
          isGenerating={isGenerating}
          onGenerateWorkspace={handleGenerateWorkspace}
          chatMessages={chatMessages}
          onClearChat={handleClearChat}
          workspaceFileNames={Object.keys(files)}
        />
      </div>

      <SaveProjectModal
        isOpen={isSaveModalOpen}
        onClose={() => setIsSaveModalOpen(false)}
        currentProject={currentProject}
        onSaveProject={handleSaveProject}
      />

      <ProjectHistoryModal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        projects={savedProjects}
        loading={loadingHistory}
        activeProjectId={currentProject?.id}
        onOpenProject={handleLoadProjectFromHistory}
        onDeleteProject={handleDeleteProjectFromHistory}
      />

      <PushGitHubModal
        isOpen={isGitHubModalOpen}
        onClose={() => setIsGitHubModalOpen(false)}
        files={files}
        defaultRepoName={currentProject?.name}
        token={token}
      />
    </div>
  );
}

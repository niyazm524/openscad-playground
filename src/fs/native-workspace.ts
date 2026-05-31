import { TreeNode } from 'primereact/treenode';
import { Source } from '../state/app-state.ts';

const textExtensions = new Set([
  '.scad',
  '.json',
  '.svg',
  '.dxf',
  '.off',
  '.txt',
  '.md',
]);

const sourceExtensions = new Set([
  ...textExtensions,
  '.stl',
  '.amf',
  '.3mf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

const workspaceDbName = 'openscad-playground-native-workspace';
const workspaceStoreName = 'handles';
const lastWorkspaceKey = 'last-workspace-root';

function extensionOf(name: string) {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.substring(i).toLowerCase();
}

function isTextPath(path: string) {
  return textExtensions.has(extensionOf(path));
}

function isSourcePath(path: string) {
  return sourceExtensions.has(extensionOf(path));
}

function joinPath(...parts: string[]) {
  return parts
    .filter(Boolean)
    .join('/')
    .replaceAll(/\/+/g, '/');
}

function mapWorkspacePath(relativePath: string) {
  const cleanPath = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (cleanPath === 'libraries') {
    return '/libraries';
  }
  if (cleanPath.startsWith('libraries/')) {
    return `/${cleanPath}`;
  }
  return `/home/${cleanPath}`;
}

function unmapWorkspacePath(path: string) {
  if (path === '/libraries') {
    return 'libraries';
  }
  if (path.startsWith('/libraries/')) {
    return path.substring(1);
  }
  if (path.startsWith('/home/')) {
    return path.substring('/home/'.length);
  }
  throw new Error(`Path ${path} is not inside the native workspace`);
}

function sortNodes(nodes: TreeNode[]) {
  nodes.sort((a, b) => {
    const aIsFolder = Boolean(a.children);
    const bIsFolder = Boolean(b.children);
    if (aIsFolder !== bIsFolder) {
      return aIsFolder ? -1 : 1;
    }
    return String(a.label ?? '').localeCompare(String(b.label ?? ''));
  });
}

async function getDirectoryHandle(root: FileSystemDirectoryHandle, relativeDir: string, create: boolean) {
  let dir = root;
  for (const part of relativeDir.split('/').filter(Boolean)) {
    dir = await dir.getDirectoryHandle(part, {create});
  }
  return dir;
}

async function writeTextFile(handle: FileSystemFileHandle, content: string) {
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
}

function idbRequest<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function openWorkspaceDb() {
  if (!('indexedDB' in window)) {
    throw new Error('IndexedDB is not available');
  }
  const request = window.indexedDB.open(workspaceDbName, 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(workspaceStoreName)) {
      request.result.createObjectStore(workspaceStoreName);
    }
  };
  return idbRequest(request);
}

async function readSavedRootHandle() {
  const db = await openWorkspaceDb();
  try {
    const transaction = db.transaction(workspaceStoreName, 'readonly');
    const store = transaction.objectStore(workspaceStoreName);
    return await idbRequest<FileSystemDirectoryHandle | undefined>(store.get(lastWorkspaceKey));
  } finally {
    db.close();
  }
}

async function saveRootHandle(rootHandle: FileSystemDirectoryHandle) {
  const db = await openWorkspaceDb();
  try {
    const transaction = db.transaction(workspaceStoreName, 'readwrite');
    const store = transaction.objectStore(workspaceStoreName);
    await idbRequest(store.put(rootHandle, lastWorkspaceKey));
  } finally {
    db.close();
  }
}

async function requestRootPermission(rootHandle: FileSystemDirectoryHandle) {
  const options = {mode: 'readwrite'};
  const handle = rootHandle as any;
  if (!handle.queryPermission && !handle.requestPermission) {
    return true;
  }
  try {
    if (await handle.queryPermission?.(options) === 'granted') {
      return true;
    }
    return await handle.requestPermission?.(options) === 'granted';
  } catch (e) {
    console.warn('Failed to request native workspace permission:', e);
    return false;
  }
}

async function queryRootPermission(rootHandle: FileSystemDirectoryHandle) {
  const handle = rootHandle as any;
  if (!handle.queryPermission) {
    return 'granted';
  }
  try {
    return await handle.queryPermission({mode: 'readwrite'});
  } catch (e) {
    console.warn('Failed to query native workspace permission:', e);
    return 'denied';
  }
}

type ScanResults = {
  sources: Source[],
  treeNodes: TreeNode[],
  fileHandles: Map<string, FileSystemFileHandle>,
  firstScadPath?: string,
};

export class NativeWorkspace {
  readonly supported = true;

  private constructor(
    readonly rootHandle: FileSystemDirectoryHandle,
    readonly name: string,
    readonly sources: Source[],
    readonly treeNodes: TreeNode[],
    private readonly fileHandles: Map<string, FileSystemFileHandle>,
    readonly firstScadPath?: string,
  ) {}

  static canOpen() {
    return 'showDirectoryPicker' in window;
  }

  static async open() {
    const picker = (window as any).showDirectoryPicker as (options?: any) => Promise<FileSystemDirectoryHandle>;
    const rootHandle = await picker({
      id: 'openscad-workspace',
      mode: 'readwrite',
      startIn: 'documents',
    });
    await saveRootHandle(rootHandle);
    await requestRootPermission(rootHandle);
    return NativeWorkspace.fromHandle(rootHandle);
  }

  static async restoreSaved() {
    if (!NativeWorkspace.canOpen()) {
      return null;
    }
    const rootHandle = await readSavedRootHandle();
    if (!rootHandle) {
      return null;
    }
    if (!await requestRootPermission(rootHandle)) {
      return null;
    }
    return NativeWorkspace.fromHandle(rootHandle);
  }

  static async restoreSavedWhenAllowed(onRestore: (workspace: NativeWorkspace) => void | Promise<void>) {
    if (!NativeWorkspace.canOpen()) {
      return () => {};
    }
    const rootHandle = await readSavedRootHandle();
    if (!rootHandle) {
      return () => {};
    }
    if (await queryRootPermission(rootHandle) === 'granted') {
      await onRestore(await NativeWorkspace.fromHandle(rootHandle));
      return () => {};
    }

    let disposed = false;
    const removeListeners = () => {
      window.removeEventListener('pointerdown', restoreOnUserActivation, true);
      window.removeEventListener('keydown', restoreOnUserActivation, true);
    };
    const cleanup = () => {
      disposed = true;
      removeListeners();
    };
    const restoreOnUserActivation = async () => {
      if (disposed) {
        return;
      }
      removeListeners();
      if (!await requestRootPermission(rootHandle) || disposed) {
        return;
      }
      await onRestore(await NativeWorkspace.fromHandle(rootHandle));
    };
    window.addEventListener('pointerdown', restoreOnUserActivation, true);
    window.addEventListener('keydown', restoreOnUserActivation, true);
    return cleanup;
  }

  static async fromHandle(rootHandle: FileSystemDirectoryHandle) {
    const scanned = await scanWorkspace(rootHandle);
    return new NativeWorkspace(
      rootHandle,
      rootHandle.name || 'Workspace',
      scanned.sources,
      scanned.treeNodes,
      scanned.fileHandles,
      scanned.firstScadPath,
    );
  }

  reload() {
    return NativeWorkspace.fromHandle(this.rootHandle);
  }

  hasPath(path: string) {
    return this.fileHandles.has(path);
  }

  getSource(path: string) {
    return this.sources.find(source => source.path === path);
  }

  async readTextFile(path: string) {
    const handle = this.fileHandles.get(path);
    if (!handle) {
      throw new Error(`No native file handle for ${path}`);
    }
    return (await handle.getFile()).text();
  }

  async saveTextFile(path: string, content: string) {
    if (!isTextPath(path)) {
      return;
    }
    const handle = this.fileHandles.get(path);
    if (!handle) {
      throw new Error(`No native file handle for ${path}`);
    }
    await writeTextFile(handle, content);
  }

  async createProject(projectName: string, content = 'cube(10);\n') {
    const safeName = projectName.trim().replaceAll(/[\\/:*?"<>|]/g, '-');
    if (!safeName) {
      throw new Error('Project name is empty');
    }
    const dir = await this.rootHandle.getDirectoryHandle(safeName, {create: true});
    const fileHandle = await dir.getFileHandle('main.scad', {create: true});
    await writeTextFile(fileHandle, content);
    return `/home/${safeName}/main.scad`;
  }

  async createTextFile(path: string, content = '') {
    const relativePath = unmapWorkspacePath(path);
    const parts = relativePath.split('/').filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) {
      throw new Error('File name is empty');
    }
    const dir = await getDirectoryHandle(this.rootHandle, parts.join('/'), true);
    const fileHandle = await dir.getFileHandle(fileName, {create: true});
    await writeTextFile(fileHandle, content);
  }

  defaultNewFilePath(activePath: string) {
    if (activePath.startsWith('/home/')) {
      const dir = activePath.substring(0, activePath.lastIndexOf('/'));
      return `${dir}/untitled.scad`;
    }
    return '/home/untitled/main.scad';
  }
}

async function scanWorkspace(rootHandle: FileSystemDirectoryHandle): Promise<ScanResults> {
  const sources: Source[] = [];
  const fileHandles = new Map<string, FileSystemFileHandle>();
  let firstScadPath: string | undefined;

  async function scanDirectory(
    dirHandle: FileSystemDirectoryHandle,
    relativeDir: string,
    mappedDir: string,
  ): Promise<TreeNode[]> {
    const nodes: TreeNode[] = [];

    for await (const [name, handle] of (dirHandle as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      if (name.startsWith('.')) {
        continue;
      }

      const relativePath = joinPath(relativeDir, name);
      const mappedPath = mapWorkspacePath(relativePath);

      if (handle.kind === 'directory') {
        const children = await scanDirectory(handle as FileSystemDirectoryHandle, relativePath, mappedPath);
        sortNodes(children);
        if (children.length > 0 || relativePath === 'libraries' || relativeDir === '') {
          nodes.push({
            icon: relativePath === 'libraries' ? 'pi pi-book' : 'pi pi-folder',
            label: name,
            key: mappedPath,
            data: mappedPath,
            selectable: false,
            children,
          });
        }
        continue;
      }

      if (handle.kind !== 'file' || !isSourcePath(name)) {
        continue;
      }

      const fileHandle = handle as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      const source: Source = {path: mappedPath};
      if (isTextPath(mappedPath)) {
        source.content = (await file.text()).replace(/\r\n/g, '\n');
      } else {
        source.data = new Uint8Array(await file.arrayBuffer());
      }
      sources.push(source);
      fileHandles.set(mappedPath, fileHandle);
      if (!firstScadPath && mappedPath.endsWith('.scad') && mappedPath.startsWith('/home/')) {
        firstScadPath = mappedPath;
      }

      nodes.push({
        icon: mappedPath.endsWith('.scad') ? 'pi pi-file-edit' : 'pi pi-file',
        label: name,
        key: mappedPath,
        data: mappedPath,
        selectable: true,
      });
    }

    return nodes;
  }

  const projectNodes = await scanDirectory(rootHandle, '', '/');
  sortNodes(projectNodes);

  return {
    sources,
    fileHandles,
    firstScadPath,
    treeNodes: [{
      icon: 'pi pi-folder-open',
      label: rootHandle.name || 'Workspace',
      key: 'native-workspace-root',
      selectable: false,
      children: projectNodes,
    }],
  };
}

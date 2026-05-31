// Portions of this file are Copyright 2021 Google LLC, and licensed under GPL2+. See COPYING.

import React, { CSSProperties, useContext, useEffect, useRef, useState } from 'react';
import Editor, { loader, Monaco } from '@monaco-editor/react';
import openscadEditorOptions from '../language/openscad-editor-options.ts';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import { InputTextarea } from 'primereact/inputtextarea';
import { Button } from 'primereact/button';
import { MenuItem } from 'primereact/menuitem';
import { Menu } from 'primereact/menu';
import { buildUrlForStateParams } from '../state/fragment-state.ts';
import { getBlankProjectState, defaultSourcePath } from '../state/initial-state.ts';
import { ModelContext, NativeWorkspaceContext } from './contexts.ts';
import FilePicker, {  } from './FilePicker.tsx';
import { NativeWorkspace } from '../fs/native-workspace.ts';

// const isMonacoSupported = false;
const isMonacoSupported = (() => {
  const ua = window.navigator.userAgent;
  const iosWk = ua.match(/iPad|iPhone/i) && ua.match(/WebKit/i);
  const android = ua.match(/Android/i);
  return !(iosWk || android);
})();

let monacoInstance: Monaco | null = null;
if (isMonacoSupported) {
  loader.init().then(mi => monacoInstance = mi);
}

export default function EditorPanel({className, style}: {className?: string, style?: CSSProperties}) {

  const model = useContext(ModelContext);
  if (!model) throw new Error('No model');

  const workspaceContext = useContext(NativeWorkspaceContext);
  const menu = useRef<Menu>(null);

  const state = model.state;
  const editorLanguage = state.params.activePath.endsWith('.scad') ? 'openscad' : 'plaintext';

  const [editor, setEditor] = useState(null as monaco.editor.IStandaloneCodeEditor | null)

  if (editor) {
    const checkerRun = state.lastCheckerRun;
    const editorModel = editor.getModel();
    if (editorModel) {
      if (checkerRun && monacoInstance) {
        monacoInstance.editor.setModelMarkers(editorModel, 'openscad', checkerRun.markers);
      }
    }
  }

  const onMount = (editor: monaco.editor.IStandaloneCodeEditor) => {
    editor.addAction({
      id: "openscad-render",
      label: "Render OpenSCAD",
      run: () => model.render({isPreview: false, now: true})
    });
    editor.addAction({
      id: "openscad-preview",
      label: "Preview OpenSCAD",
      run: () => model.render({isPreview: true, now: true})
    });
    editor.addAction({
      id: "openscad-save-current-file",
      label: "Save OpenSCAD file",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => model.saveCurrentFile()
    });
    editor.addAction({
      id: "openscad-save-project",
      label: "Save OpenSCAD project",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS],
      run: () => model.saveProject()
    });
    setEditor(editor)
  }

  useEffect(() => {
    const editorModel = editor?.getModel();
    if (editorModel && monacoInstance) {
      monacoInstance.editor.setModelLanguage(editorModel, editorLanguage);
    }
  }, [editor, editorLanguage, state.params.activePath]);

  return (
    <div className={`editor-panel ${className ?? ''}`} style={{
      // maxWidth: '5 0vw',
      display: 'flex',
      flexDirection: 'column',
      // position: 'relative',
      // width: '100%', height: '100%',
      ...(style ?? {})
    }}>
      <div className='flex flex-row gap-2' style={{
        margin: '5px',
      }}>
          
        <Menu model={[
          {
            label: "New project",
            icon: 'pi pi-plus-circle',
            command: () => window.open(buildUrlForStateParams(getBlankProjectState()), '_blank'),
            target: '_blank',
          },
          {
            // TODO: share text, title and rendering image
            // https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share
            label: 'Share project',
            icon: 'pi pi-share-alt',
            disabled: true,
          },
          {
            separator: true
          },  
          {
            label: 'Open workspace folder',
            icon: 'pi pi-folder-open',
            disabled: !NativeWorkspace.canOpen(),
            command: async () => {
              const workspace = await NativeWorkspace.open();
              workspaceContext?.setWorkspace(workspace);
              await model.openWorkspace(workspace);
            },
          },
          ...(workspaceContext?.workspace ? [
            {
              label: `Refresh ${workspaceContext.workspace.name}`,
              icon: 'pi pi-refresh',
              command: async () => {
                const workspace = await workspaceContext.workspace!.reload();
                workspaceContext.setWorkspace(workspace);
                if (!workspace.hasPath(state.params.activePath)) {
                  await model.openWorkspace(workspace);
                }
              },
            },
            {
              label: 'New project folder',
              icon: 'pi pi-folder-plus',
              command: async () => {
                const name = window.prompt('Project folder name', 'untitled');
                if (!name) return;
                const activePath = await workspaceContext.workspace!.createProject(name);
                const workspace = await workspaceContext.workspace!.reload();
                workspaceContext.setWorkspace(workspace);
                await model.openWorkspaceFile(workspace, activePath);
              },
            },
          ] as MenuItem[] : []),
          {
            separator: true
          },  
          {
            // TODO: popup to ask for file name
            label: workspaceContext?.workspace ? "New file in project" : "New file",
            icon: 'pi pi-plus',
            disabled: !workspaceContext?.workspace,
            command: async () => {
              const workspace = workspaceContext?.workspace;
              if (!workspace) return;
              const defaultPath = workspace.defaultNewFilePath(state.params.activePath);
              const rawPath = window.prompt('Workspace path', defaultPath);
              if (!rawPath) return;
              const path = rawPath.startsWith('/')
                ? rawPath
                : `${state.params.activePath.substring(0, state.params.activePath.lastIndexOf('/'))}/${rawPath}`;
              await workspace.createTextFile(path, '');
              const refreshed = await workspace.reload();
              workspaceContext.setWorkspace(refreshed);
              await model.openWorkspaceFile(refreshed, path);
            },
          },
          {
            label: "Copy to new file",
            icon: 'pi pi-clone',
            disabled: true,
          },
          {
            label: "Upload file(s)",
            icon: 'pi pi-upload',
            disabled: true,
          },
          {
            label: 'Download sources',
            icon: 'pi pi-download',
            disabled: true,
          },
          {
            separator: true
          },
          {
            separator: true
          },
          {
            label: 'Select All',
            icon: 'pi pi-info-circle',
            command: () => editor?.trigger(state.params.activePath, 'editor.action.selectAll', null),
          },
          {
            separator: true
          },
          {
            label: 'Find',
            icon: 'pi pi-search',
            command: () => editor?.trigger(state.params.activePath, 'actions.find', null),
          },
        ] as MenuItem[]} popup ref={menu} />
        <Button title="Editor menu" rounded text icon="pi pi-ellipsis-h" onClick={(e) => menu.current && menu.current.toggle(e)} />
        
        <FilePicker 
            style={{
              flex: 1,
            }}/>

        {state.params.activePath !== defaultSourcePath && 
          <Button icon="pi pi-chevron-left" 
          text
          onClick={() => model.openFile(defaultSourcePath)} 
          title={`Go back to ${defaultSourcePath}`}/>}

      </div>

      
      <div style={{
        position: 'relative',
        flex: 1
      }}>
        {isMonacoSupported && (
          <Editor
            className="openscad-editor absolute-fill"
            defaultLanguage={editorLanguage}
            language={editorLanguage}
            path={state.params.activePath}
            value={model.source}
            onChange={s => model.source = s ?? ''}
            onMount={onMount} // TODO: This looks a bit silly, does it trigger a re-render??
            options={{
              ...openscadEditorOptions,
              fontSize: 16,
              lineNumbers: state.view.lineNumbers ? 'on' : 'off',
            }}
          />
        )}
        {!isMonacoSupported && (
          <InputTextarea 
            className="openscad-editor absolute-fill"
            value={model.source}
            onChange={s => model.source = s.target.value ?? ''}  
          />
        )}
      </div>

      <div style={{
        display: state.view.logs ? undefined : 'none',
        overflowY: 'scroll',
        height: 'calc(min(200px, 30vh))',
      }}>
        {(state.currentRunLogs ?? []).map(([type, text], i) => (
          <pre key={i}>{text}</pre>
        ))}
      </div>
    
    </div>
  )
}

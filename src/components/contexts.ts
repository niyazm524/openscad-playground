import React from "react";
import { Model } from "../state/model.ts";
import { NativeWorkspace } from "../fs/native-workspace.ts";

export const FSContext = React.createContext<FS | undefined>(undefined);

export const NativeWorkspaceContext = React.createContext<{
  workspace: NativeWorkspace | null,
  setWorkspace: (workspace: NativeWorkspace | null) => void,
} | null>(null);

export const ModelContext = React.createContext<Model | null>(null);

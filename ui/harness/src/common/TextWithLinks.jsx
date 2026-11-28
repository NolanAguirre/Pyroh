import { useCallback } from 'react'
import { FileLinkProvider as SharedFileLinkProvider } from 'component-library'
import api from '../api'

export { TextWithLinks as default, MarkdownLink } from 'component-library'

export const FileLinkProvider = ({ workspaceId, onOpenFile, children }) => {
  const openFile = useCallback(async (href) => {
    const path = href.includes('/') ? href : `./${href}`
    const { files } = await api.fsMessageFiles(workspaceId, `<${path}>`)
    if (!files.length) throw new Error('File not found in this workspace')
    onOpenFile(files[0].path)
  }, [workspaceId, onOpenFile])

  return <SharedFileLinkProvider onOpenFile={workspaceId && onOpenFile ? openFile : null} fileLinkTitle="Open in Code Explorer">{children}</SharedFileLinkProvider>
}

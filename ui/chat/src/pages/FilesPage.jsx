import FileWorkspace from '../components/FileWorkspace.jsx'

const FilesPage = ({ active, accountId, workspaceId, navigationGuard }) => {
  if (!accountId) return <p className="file-explorer__empty">Choose an account in Chat to view its files.</p>
  return <FileWorkspace key={`${accountId}:${workspaceId || '_default'}`} accountId={accountId} workspaceId={workspaceId} active={active} navigationGuard={navigationGuard} />
}

export default FilesPage

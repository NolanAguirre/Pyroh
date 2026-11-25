import FileExplorer from '../components/FileExplorer.jsx'

const FilesPage = ({ active, accountId, workspaceId }) => {
  if (!accountId) return <p className="file-explorer__empty">Choose an account in Chat to view its files.</p>
  return <FileExplorer accountId={accountId} workspaceId={workspaceId} active={active} devId="6fhk8tz" />
}

export default FilesPage

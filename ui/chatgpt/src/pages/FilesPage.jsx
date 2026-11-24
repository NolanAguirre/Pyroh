import FileExplorer from '../components/FileExplorer.jsx'

const FilesPage = ({ active, accountId }) => {
  if (!accountId) return <p className="file-explorer__empty">Choose an account in Chat to view its files.</p>
  return <FileExplorer key={accountId} accountId={accountId} active={active} devId="6fhk8tz" />
}

export default FilesPage

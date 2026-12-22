import { Alert } from 'antd'
import { LoadingOutlined } from '@ant-design/icons'
import MarkdownRendererWrapper from '@/app/components/common/MarkdownRendererWrapper'
import ReasoningCollapse from '@/app/components/common/ReasoningCollapse'

export default function WordDetails({
  word,
  wordDetails,
  reasoning,
  loading = false,
  error = null,
}: {
  word?: string
  wordDetails: string
  reasoning: string
  loading?: boolean
  error?: string | null
}) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <ReasoningCollapse content={reasoning} />
      {error && <Alert type="error" showIcon message={error} className="m-3" />}
      {loading && !wordDetails && !reasoning && !error && (
        <div className="p-4 flex items-center gap-2 text-sm text-[var(--rb-text-secondary)]">
          <LoadingOutlined />
          {word && <span className="truncate font-medium">{word}</span>}
        </div>
      )}
      <MarkdownRendererWrapper content={wordDetails} />
    </div>
  )
}

WordDetails.displayName = 'WordDetails'

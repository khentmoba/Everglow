// Keepsakes pair: Bucket List & Our Journal side-by-side without nested-card chrome.
import { BucketListPreview } from '../bucket_list/BucketListPreview';
import { DashboardPair } from './DashboardZoneHeader';
import { JournalPreview } from './JournalPreview';

export function KeepsakesCluster() {
  return <DashboardPair left={<BucketListPreview />} right={<JournalPreview />} />;
}

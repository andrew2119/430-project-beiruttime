import { PartsProof, type DataSet } from './view';
const sets:readonly DataSet[] = ['demo','worst','empty','one'];
export default async function Page({searchParams}:{searchParams:Promise<{data?:string}>}) {
  const query = await searchParams;
  return <PartsProof data={sets.find(set => set === query.data) ?? 'demo'}/>;
}

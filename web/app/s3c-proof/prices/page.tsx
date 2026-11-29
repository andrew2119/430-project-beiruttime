import { PricesProof } from './view';
export default async function Page({searchParams}:{searchParams:Promise<{state?:string}>}) {
  const query = await searchParams;
  return <PricesProof state={query.state === 'empty' ? 'empty' : query.state === 'loading' ? 'loading' : 'filled'}/>;
}

import { Boxes, CircleSlash, List, Square, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DATA_MODES } from './model';

export const DATA_MODE_ICONS: Record<(typeof DATA_MODES)[number], ReactNode> = {demo:<List/>,worst:<TriangleAlert/>,empty:<CircleSlash/>,one:<Square/>,thousand:<Boxes/>};

'use client';
import { Select } from '@beirut-time/ui/foundation';
import { useCopy } from './common';

export function OperationSelect({label,value,onValueChange,options}:{label:string;value:string;onValueChange:(value:string)=>void;options:{value:string;label:string}[]}) {
  const {t}=useCopy();
  return <Select label={label} value={value} onValueChange={onValueChange} options={options} messages={{placeholder:t('chooseOption'),filter:t('filterOptions'),emptyTitle:t('empty'),emptyBody:t('emptyBody'),close:t('close'),loading:t('loading'),errorTitle:t('unavailable'),errorBody:t('unavailableBody'),retry:t('retry')}}/>;
}

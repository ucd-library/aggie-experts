import {PayloadUtils} from '@ucd-lib/cork-app-utils'

const ID_ORDER = [
  'lastInitial', 
  'page', 
  'size', 
  'browseExperts', 
  'browseGrants', 
  'browseWorks', 
  'expertId', 
  'subpage', 
  'search', 
  'grantId', 
  'browseType', 
  'workId', 
  'previewEsIndex',
  'previewEsIndexExperts',
  'previewEsIndexGrants',
  'previewEsIndexWorks',
  'browseAz',
  'dept',
  'status',
  'type',
  'availability',
  'dateFrom',
  'dateTo',
  'browseCounts',
  'pagePath'
];

let inst = new PayloadUtils({
  idParts: ID_ORDER,
  customKeyFormat : {
    org : val => val || '_',
  }
});
export default inst;

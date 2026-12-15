import {
  AlignLeft,
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Link2,
  NotebookPen,
  Package,
  Paperclip,
  Presentation,
  Type,
  type LucideIcon,
} from 'lucide-react';
import type { FieldType } from '@/types/workshop';
import type { BuiltinFieldKey, FileKind } from '@/lib/plan-fields';

/** Icon of a field type (sidebar, slots, dialog). */
export const FIELD_TYPE_ICONS: Record<FieldType, LucideIcon> = {
  text: Type,
  longtext: AlignLeft,
  link: Link2,
  file: Paperclip,
};

export const BUILTIN_FIELD_ICONS: Record<BuiltinFieldKey, LucideIcon> = {
  notes: NotebookPen,
  material: Package,
};

/** Icon of a stored file by its kind (from the extension; csv and md are stored as text/plain). */
export const FILE_KIND_ICONS: Record<FileKind, LucideIcon> = {
  image: FileImage,
  pdf: FileText,
  text: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  document: FileText,
  archive: FileArchive,
  other: File,
};

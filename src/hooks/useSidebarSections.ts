import { useState, useCallback } from 'react';

type SectionKey = 'blockTypes' | 'persons' | 'fields' | 'library' | 'templates' | 'settings';

interface UseSidebarSectionsOptions {
  onLibraryOpen: () => void;
  onTemplatesOpen: () => void;
}

/**
 * Manages the expanded/collapsed state of sidebar sections.
 * Triggers data refresh callbacks when library or templates sections are opened.
 */
export const useSidebarSections = ({
  onLibraryOpen,
  onTemplatesOpen,
}: UseSidebarSectionsOptions) => {
  const [expandedSections, setExpandedSections] = useState<Record<SectionKey, boolean>>({
    blockTypes: true,
    persons: false,
    fields: false,
    library: false,
    templates: false,
    settings: false,
  });

  const toggleSection = useCallback((section: SectionKey) => {
    const opening = !expandedSections[section];
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
    // Outside the state updater: updaters may run twice (StrictMode), this one fetches.
    if (opening && section === 'library') onLibraryOpen();
    if (opening && section === 'templates') onTemplatesOpen();
  }, [expandedSections, onLibraryOpen, onTemplatesOpen]);

  const openSection = useCallback((section: SectionKey) => {
    setExpandedSections(prev => ({ ...prev, [section]: true }));
    if (section === 'library') onLibraryOpen();
    if (section === 'templates') onTemplatesOpen();
  }, [onLibraryOpen, onTemplatesOpen]);

  const closeSection = useCallback((section: SectionKey) => {
    setExpandedSections(prev => ({ ...prev, [section]: false }));
  }, []);

  return { expandedSections, toggleSection, openSection, closeSection };
};

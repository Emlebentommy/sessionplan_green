/**
 * useSessionCloseFlow — Leaving the planner for the session overview.
 *
 * Pending edits are sent on the way out (see useWorkshopServerSync), so
 * closing normally just leaves. Only when edits cannot be saved right now (an
 * open conflict, saving fails) does it ask first. The close button and Esc
 * share this flow.
 */
import { useCallback, useState } from 'react';

interface UseSessionCloseFlowArgs {
  /** Read at the moment of closing: would unsaved edits get lost? */
  getHasUnsavedCloseRisk: () => boolean;
  /** Leaves the planner. */
  onClose: () => void;
}

interface SessionCloseFlow {
  showCloseConfirmDialog: boolean;
  /** Close button and Esc: leaves, or asks first when edits would get lost. */
  handleClose: () => void;
  handleCloseConfirmOpenChange: (open: boolean) => void;
  handleConfirmCloseSession: () => void;
}

export const useSessionCloseFlow = ({ getHasUnsavedCloseRisk, onClose }: UseSessionCloseFlowArgs): SessionCloseFlow => {
  const [showCloseConfirmDialog, setShowCloseConfirmDialog] = useState(false);

  const handleClose = useCallback(() => {
    if (getHasUnsavedCloseRisk()) setShowCloseConfirmDialog(true);
    else onClose();
  }, [getHasUnsavedCloseRisk, onClose]);

  return {
    showCloseConfirmDialog,
    handleClose,
    handleCloseConfirmOpenChange: setShowCloseConfirmDialog,
    handleConfirmCloseSession: () => {
      setShowCloseConfirmDialog(false);
      onClose();
    },
  };
};

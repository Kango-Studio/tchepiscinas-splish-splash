import { useState } from "react";
import { Modal } from "@heroui/react";
import { ClientDetailPage, type ClientTab } from "./ClientDetailPage";

export function ClientDetailModal({
  clientId,
  initialTab = "geral",
  onClose,
}: {
  clientId: string;
  initialTab?: ClientTab;
  onClose: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [visitId, setVisitId] = useState<string>();

  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg" scroll="inside" className="sm:w-[min(100vw,85rem)]">
        <Modal.Dialog className="min-w-0 max-w-none">
          <Modal.CloseTrigger aria-label="Fechar cadastro" />
          <Modal.Header>
            <Modal.Heading>Cadastro do cliente</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="min-w-0 pb-5">
            <ClientDetailPage
              clientId={clientId}
              tab={tab}
              onTabChange={setTab}
              visitId={visitId}
              onVisitChange={setVisitId}
              onClose={onClose}
            />
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Download,
  Eye,
  FileText,
  Hourglass,
  Receipt,
  X,
  ImageIcon,
  Camera,
} from "lucide-react";
import { toast } from "sonner";
import styles from "./validate.module.scss";
import { formatMoney, RUSSIA } from "@/lib/data";
import { getLinks } from "@/lib/payment-networks";
import {
  getTransactionAmounts,
  isProcessingStatus,
  isTransactionPaid,
  isWaitingStatus,
  parseTransactionRoute,
  paymentCardOrigin as resolvePaymentCardOrigin,
} from "@/lib/transaction-utils";
import Loading from "@/components/Loading";
import { TransactionDetailsModal } from "@/components/transaction-details-modal";
import {
  useGetTransactonById,
  useUpdateTransaction,
  useAssignPaymentCard,
  useGetPaymentNetworks,
  invalidateTransactionQueries,
} from "@/hooks/useTransaction";
import { uploadFiles } from "@/app/actions/file";
import {
  compressImageFilesForUpload,
  formatFileSize,
  MAX_SINGLE_REQUEST_BYTES,
} from "@/lib/compress-image";
import {
  MAX_PROOF_FILES,
  PROOF_FILE_ACCEPT,
  isProofPdf,
  validateProofFiles,
} from "@/lib/upload-proof";
import {
  isNotFound,
  isRateLimited,
  isValidationError,
  unwrapAction,
} from "@/lib/auth-errors";
import axios from "axios";
import type { ITrasanctionResponse } from "@/types/transaction";
import { Status } from "@/types/transaction";
import type { ICard, IResponseCard } from "@/types/networks";
import { downloadAttachedFile } from "@/lib/storage-uri";
import { useGetCards, useGetCountries } from "@/hooks/useCountry";
import { ICountry } from "@/types/country";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/dictionaries";
import PaymentTimer from "@/components/transfert/PaymentTimer";

type StatusVariant = "progress" | "confirmed" | "success" | "error";

function isErrorStatus(status: Status | string | undefined) {
  return status === Status.ERROR || status === "ERROR";
}

function getTransferStatusView(
  status: Status | string | undefined,
  amountLabel: string,
  t: (key: MessageKey, vars?: Record<string, string | number>) => string,
) {
  if (isErrorStatus(status)) {
    return {
      variant: "error" as StatusVariant,
      titleEm: t("validate.failedEm"),
      text: t("validate.failedText", { amount: amountLabel }),
    };
  }

  if (status === Status.FINISH || status === "FINISH") {
    return {
      variant: "success" as StatusVariant,
      titleEm: t("validate.successEm"),
      text: t("validate.successText", { amount: amountLabel }),
    };
  }

  if (status === Status.CONFIRMED || status === "CONFIRMED") {
    return {
      variant: "confirmed" as StatusVariant,
      titleEm: t("validate.confirmedEm"),
      text: t("validate.confirmedText", { amount: amountLabel }),
    };
  }

  return {
    variant: "progress" as StatusVariant,
    titleEm: t("validate.progressEm"),
    text: t("validate.progressText", { amount: amountLabel }),
  };
}

function TransferStatusIcon({ variant }: { variant: StatusVariant }) {
  return (
    <div
      className={`${styles.progressRing} ${styles[`ring_${variant}`]}`}
      aria-hidden
    >
      <svg className={styles.progressRingSvg} viewBox="0 0 96 96">
        <circle className={styles.progressTrack} cx="48" cy="48" r="42" />
        <circle className={styles.progressArc} cx="48" cy="48" r="42" />
      </svg>
      <div className={styles.progressInner}>
        {variant === "progress" ? (
          <>
            <Hourglass size={26} strokeWidth={1.75} />
            <div className={styles.progressDots}>
              {Array.from({ length: 5 }).map((_, index) => (
                <span key={index} className={styles.progressDot} />
              ))}
            </div>
          </>
        ) : variant === "error" ? (
          <X size={34} strokeWidth={2.25} />
        ) : (
          <Check size={34} strokeWidth={2.25} />
        )}
      </div>
    </div>
  );
}

function ValidateFlow() {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const txId = params.get("id") ?? undefined;

  const { countries } = useGetCountries();

  const { transaction, isGettingTransaction, isTransactionError, refetch } =
    useGetTransactonById(txId);

  const { isUpdatingTransaction } = useUpdateTransaction();
  const { assignCard, isAssigningPaymentCard } = useAssignPaymentCard();
  const queryClient = useQueryClient();

  const [paidLocally, setPaidLocally] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [assignedCard, setAssignedCard] = useState<ICard | null>(null);
  const [pickedNetworkId, setPickedNetworkId] = useState<string | null>(null);
  const [proofFiles, setProofFiles] = useState<
    { file: File; previewUrl: string }[]
  >([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      proofFiles.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
    };
  }, [proofFiles]);

  const tx = transaction as ITrasanctionResponse | undefined;

  const { from, to, fromCode } = useMemo(
    () => parseTransactionRoute(tx?.code),
    [tx?.code],
  );

  const countryFrom = useMemo(() => {
    const origin = fromCode.toLowerCase();
    return (countries as ICountry[])?.find(
      (country: ICountry) => (country.name ?? "").toLowerCase() === origin,
    );
  }, [countries, fromCode]);

  const paymentOrigin = resolvePaymentCardOrigin(
    tx?.code,
    fromCode,
    countryFrom?.name,
  );
  const isPaymentCardOrigin = paymentOrigin !== null;
  const mustChooseDepositNetwork =
    paymentOrigin !== null && paymentOrigin !== "ru";

  const { cards, isLoading: isLoadingCards } = useGetCards(
    isPaymentCardOrigin ? undefined : countryFrom?.id,
  );

  const {
    paymentNetworks,
    isLoadingPaymentNetworks,
    isPaymentNetworksError,
  } = useGetPaymentNetworks(tx?.id ?? txId, isPaymentCardOrigin);

  const linkedCard = tx?.card ?? assignedCard;
  const hasLinkedCard = isPaymentCardOrigin && !!linkedCard;

  const selectedNetworkId =
    pickedNetworkId &&
    paymentNetworks.some((network) => network.id === pickedNetworkId)
      ? pickedNetworkId
      : hasLinkedCard && paymentNetworks.length
        ? paymentNetworks[0].id
        : !mustChooseDepositNetwork && paymentNetworks.length === 1
          ? paymentNetworks[0].id
          : null;
  const showNetworkChoice =
    !hasLinkedCard &&
    paymentNetworks.length > 0 &&
    (mustChooseDepositNetwork || paymentNetworks.length > 1);

  const paymentCards = useMemo(
    () =>
      (cards as IResponseCard[] | undefined)?.filter((card) => card.isActive),
    [cards],
  );

  const amounts = useMemo(
    () => (tx ? getTransactionAmounts(tx, from, to) : null),
    [tx, from, to],
  );

  const isWaiting = isWaitingStatus(tx?.status);
  const isProcessing = isProcessingStatus(tx?.status);
  const isError = isErrorStatus(tx?.status);
  const isPaid = tx ? isTransactionPaid(tx.status) : false;

  const showStatusScreen =
    paidLocally || isProcessing || isPaid || isError;

  const canPay = tx && isWaiting && !showStatusScreen;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;

    const result = validateProofFiles(files, proofFiles.length);
    if (!result.ok) {
      if (result.error === "invalid_type") {
        toast.error(t("validate.invalidFileType"));
      } else if (result.error === "file_too_large") {
        toast.error(t("validate.fileTooLarge"));
      } else {
        toast.error(t("validate.tooManyFiles", { max: MAX_PROOF_FILES }));
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const newEntries = result.files.map((file) => ({
      file,
      previewUrl: URL.createObjectURL(file),
    }));

    setProofFiles((prev) => [...prev, ...newEntries]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const removeProof = (index: number) => {
    setProofFiles((prev) => {
      const entry = prev[index];
      if (entry) URL.revokeObjectURL(entry.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleAssignPaymentCard = async () => {
    if (!tx || !paymentOrigin || !selectedNetworkId || isAssigningPaymentCard)
      return;
    if (mustChooseDepositNetwork && !hasLinkedCard && !pickedNetworkId) return;
    const transactionId = tx.id ?? txId;
    if (!transactionId) return;

    try {
      const result = await assignCard({
        transactionId,
        networkId: selectedNetworkId,
      });
      if (result.card) setAssignedCard(result.card);
      await invalidateTransactionQueries(queryClient);
    } catch {
      toast.error(t("validate.russiaSendError"));
    }
  };

  const handleCopyPayment = async (text: string) => {
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("validate.copied"));
    } catch {
      toast.error(t("validate.copyError"));
    }
  };

  const markPaymentConfirmed = async () => {
    setPaidLocally(true);
    await invalidateTransactionQueries(queryClient);
    toast.success(t("validate.paymentSaved"));
  };

  const handleConfirm = async () => {
    if (!tx || !txId || isSubmitting) return;
    if (!tx.card && !assignedCard) {
      toast.error(t("validate.needPaymentCoords"));
      return;
    }
    if (!proofFiles.length) {
      toast.error(t("validate.addProof"));
      return;
    }

    const transactionId = tx.id ?? txId;
    setIsSubmitting(true);

    try {
      const compressedFiles = await compressImageFilesForUpload(
        proofFiles.map(({ file }) => file),
      );

      const totalBytes = compressedFiles.reduce(
        (sum, file) => sum + file.size,
        0,
      );

      if (totalBytes > MAX_SINGLE_REQUEST_BYTES) {
        toast.error(
          t("validate.tooLarge", { size: formatFileSize(totalBytes) }),
        );
        return;
      }

      await unwrapAction(
        uploadFiles(
          compressedFiles,
          transactionId,
          t("validate.proofLabel"),
        ),
      );
      await markPaymentConfirmed();
    } catch (error) {
      if (isNotFound(error)) {
        toast.error(t("validate.ownershipDenied"));
        return;
      }
      if (isValidationError(error)) {
        toast.error(t("validate.invalidFileType"));
        return;
      }
      if (isRateLimited(error)) {
        toast.error(t("auth.rateLimited"));
        return;
      }
      if (axios.isAxiosError(error) && error.response?.status === 413) {
        toast.error(t("validate.tooLargeRetry"));
        return;
      }

      const { data: updatedTx } = await refetch();
      if (updatedTx && !isWaitingStatus(updatedTx.status)) {
        await markPaymentConfirmed();
        return;
      }
      toast.error(t("validate.confirmError"));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (txId && isGettingTransaction) {
    return (
      <main>
        <Loading />
      </main>
    );
  }

  if (!txId) {
    return (
      <main>
        <div className={styles.empty}>
          <p>{t("validate.noPending")}</p>
          <button
            className={styles.ghostBtn}
            style={{ marginTop: 20 }}
            onClick={() => router.push("/transfer")}
          >
            {t("transfer.newTransfer")}
          </button>
        </div>
      </main>
    );
  }

  if (isTransactionError || !tx || !amounts) {
    return (
      <main>
        <div className={styles.empty}>
          <p>{t("validate.notFound")}</p>
          <p className={styles.proofHint} style={{ marginTop: 8 }}>
            {t("validate.ownershipHint")}
          </p>
          <button
            className={styles.ghostBtn}
            style={{ marginTop: 20 }}
            onClick={() => router.push("/transactions")}
          >
            {t("validate.viewMyTransactions")}
          </button>
        </div>
      </main>
    );
  }

  const paymentLabel =
    tx.Network?.pubicName ?? tx.Network?.name ?? tx.networkId;
  const sourceCountry = from ?? RUSSIA;
  const destCountry = to ?? RUSSIA;

  if (showStatusScreen) {
    const amountLabel = formatMoney(tx.amountToPayOut, destCountry);
    const statusView = getTransferStatusView(tx.status, amountLabel, t);

    return (
      <main>
        <motion.div
          className={`${styles.success} ${styles[`status_${statusView.variant}`]}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >
          <motion.div
            key={statusView.variant}
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: "spring", stiffness: 220, damping: 15 }}
          >
            <TransferStatusIcon variant={statusView.variant} />
          </motion.div>
          <h1 className={styles.successTitle}>
            {t("validate.transferLabel")} <em>{statusView.titleEm}</em>
          </h1>
          <p className={styles.successText}>{statusView.text}</p>
          <span className={styles.txidPill}>{tx.txid}</span>

          <div className={styles.successActions}>
            {(tx.status === Status.FINISH || tx.status === "FINISH") &&
              (tx.receipts?.[0] ? (
                <button
                  type="button"
                  className={styles.payBtn}
                  onClick={() =>
                    downloadAttachedFile(
                      tx.receipts![0].uri,
                      `recu-${tx.txid}.pdf`,
                    )
                  }
                >
                  <Download size={18} /> {t("validate.downloadReceipt")}
                </button>
              ) : (
                <p className={styles.payMethodsHint}>
                  {t("validate.receiptPending")}
                </p>
              ))}
            <button
              className={styles.payBtn}
              onClick={() => setShowDetails(true)}
            >
              <Eye size={18} /> {t("validate.viewDetails")}
            </button>
            <button
              className={styles.ghostBtn}
              onClick={() => router.push("/transactions")}
            >
              <Receipt size={18} /> {t("validate.viewMyTransactions")}
            </button>
          </div>
        </motion.div>

        <TransactionDetailsModal
          tx={tx}
          open={showDetails}
          onClose={() => setShowDetails(false)}
        />
      </main>
    );
  }

  return (
    <main>
      <div className={styles.wrap}>
        <button
          className={styles.back}
          onClick={() => router.push("/transfer")}
        >
          <ArrowLeft size={16} /> {t("common.back")}
        </button>

        <h1 className={styles.title}>
          {t("validate.title")} <em>{t("validate.titleEm")}</em>
        </h1>
        <p className={styles.subtitle}>{t("validate.subtitle")}</p>

        {canPay && (
          <PaymentTimer startedAt={tx.createdAt} txId={tx.id ?? txId} />
        )}

        <div className={styles.card}>
          <div className={styles.route}>
            <div className={styles.routeSide}>
              <span className={styles.flag}>{sourceCountry.flag}</span>
              <span className={styles.countryName}>{sourceCountry.name}</span>
            </div>
            <ArrowRight className={styles.routeArrow} size={22} />
            <div className={`${styles.routeSide} ${styles.right}`}>
              <span className={styles.flag}>{destCountry.flag}</span>
              <span className={styles.countryName}>{destCountry.name}</span>
            </div>
          </div>

          <div className={styles.route}>
            <div className={styles.amountBlock}>
              <span className={styles.amountLabel}>{t("validate.sent")}</span>
              <span className={styles.amountValue}>
                {formatMoney(amounts.totalAmount, sourceCountry)}
              </span>
            </div>
            <div className={styles.amountBlock} style={{ textAlign: "right" }}>
              <span className={styles.amountLabel}>{t("validate.received")}</span>
              <span className={`${styles.amountValue} ${styles.gold}`}>
                {formatMoney(amounts.received, destCountry)}
              </span>
            </div>
          </div>
        </div>

        <div className={styles.card}>
          <p className={styles.cardTitle}>{t("txDetails.recipient")}</p>
          <div className={styles.rows}>
            <div className={styles.row}>
              <span className={styles.rowLabel}>{t("common.lastName")}</span>
              <span className={styles.rowValue}>{tx.receiverName}</span>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>{t("common.phone")}</span>
              <span className={styles.rowValue}>{tx.receiverPhone}</span>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>{t("txDetails.network")}</span>
              <span className={styles.rowValue}>{paymentLabel}</span>
            </div>
          </div>
        </div>

        {tx.card && !isPaymentCardOrigin && (
          <div className={styles.card}>
            <p className={styles.cardTitle}>{t("validate.paymentAccount")}</p>
            <div className={styles.rows}>
              <div className={styles.row}>
                <span className={styles.rowLabel}>{t("validate.holder")}</span>
                <span className={styles.rowValue}>{tx.card.fullName}</span>
              </div>
              <div className={styles.row}>
                <span className={styles.rowLabel}>{t("validate.number")}</span>
                <span className={styles.rowValue}>{tx.card.phone}</span>
              </div>
            </div>
          </div>
        )}

        {isProcessing && !showStatusScreen && (
          <div className={styles.processing}>
            <span className={styles.spinner} />
            <p>{t("validate.processing")}</p>
          </div>
        )}

        {canPay && (
          <div className={styles.payBar}>
            <div className={styles.total}>
              <span className={styles.totalLabel}>{t("transfer.totalToPay")}</span>
              <span className={styles.totalValue}>
                {formatMoney(amounts.totalAmount, sourceCountry)}
              </span>
            </div>
            <div className={styles.payMethods}>
              <p className={styles.payMethodsTitle}>
                {t("validate.paymentMethod")}
              </p>
              {isPaymentCardOrigin ? (
                <div className={styles.russiaPay}>
                  {hasLinkedCard ? (
                    <>
                      <p className={styles.payMethodsHint}>
                        {t("validate.coordsAttachedHint")}
                      </p>
                      {linkedCard?.isLink ? (
                        <Link
                          className={styles.payLink}
                          href={
                            linkedCard.content || linkedCard.phone || "#"
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {linkedCard.fullName ||
                            linkedCard.content ||
                            linkedCard.phone}
                        </Link>
                      ) : (
                        <div className={styles.payContainer}>
                          <span className={styles.payContent}>
                            {linkedCard?.fullName ? (
                              <strong>{linkedCard.fullName} : </strong>
                            ) : null}
                            {linkedCard?.content || linkedCard?.phone || ""}
                          </span>
                          <button
                            type="button"
                            className={styles.copyBtn}
                            aria-label={t("validate.copyPaymentAria")}
                            onClick={() =>
                              handleCopyPayment(
                                linkedCard?.content || linkedCard?.phone || "",
                              )
                            }
                          >
                            <Copy size={16} />
                          </button>
                        </div>
                      )}
                    </>
                  ) : isLoadingPaymentNetworks ? (
                    <p className={styles.payMethodsHint}>
                      {t("validate.loadingPayment")}
                    </p>
                  ) : isPaymentNetworksError || paymentNetworks.length === 0 ? (
                    <p className={styles.payMethodsHint}>
                      {t("validate.noNetworks")}
                    </p>
                  ) : (
                    <>
                      {showNetworkChoice ? (
                        <>
                          <p className={styles.payMethodsHint}>
                            {t("validate.chooseNetwork")}
                          </p>
                          <div
                            className={styles.networkChips}
                            role="radiogroup"
                            aria-label={t("validate.chooseNetwork")}
                          >
                            {paymentNetworks.map((network) => {
                              const isSelected =
                                selectedNetworkId === network.id;
                              return (
                                <button
                                  key={network.id}
                                  type="button"
                                  role="radio"
                                  aria-checked={isSelected}
                                  className={`${styles.networkChip} ${isSelected ? styles.networkChipActive : ""}`}
                                  onClick={() =>
                                    setPickedNetworkId(network.id)
                                  }
                                  disabled={isAssigningPaymentCard}
                                >
                                  {network.pubicName}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className={styles.payBtn}
                        onClick={handleAssignPaymentCard}
                        disabled={
                          isAssigningPaymentCard || !selectedNetworkId
                        }
                      >
                        {isAssigningPaymentCard ? (
                          <>
                            <span className={styles.spinner} />{" "}
                            {t("validate.loadingPaymentCoords")}
                          </>
                        ) : (
                          t("validate.showPaymentCoords")
                        )}
                      </button>
                    </>
                  )}
                </div>
              ) : isLoadingCards ? (
                <p className={styles.payMethodsHint}>
                  {t("validate.loadingPayment")}
                </p>
              ) : paymentCards?.length ? (
                <div className={styles.payMethodsList}>
                  {paymentCards.map((el) => {
                    const networkFlag = getLinks(el.network?.name ?? "");
                    const isSbpLogo = networkFlag?.includes("sbp-logo");

                    return el.isLink ? (
                      <Link
                        key={el.id}
                        className={`${styles.payLink} ${isSbpLogo ? styles.payLinkSbp : ""}`}
                        href={el.content || "#"}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {networkFlag ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={networkFlag}
                            alt={el.network?.pubicName}
                            className={
                              isSbpLogo ? styles.payLinkSbpImg : undefined
                            }
                          />
                        ) : (
                          t("validate.payWith", {
                            name: el.network?.pubicName ?? "",
                          })
                        )}
                      </Link>
                    ) : (
                      <div key={el.id} className={styles.payContainer}>
                        <span className={styles.payContent}>
                          {networkFlag ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={networkFlag}
                              alt={el.network?.name}
                              className={
                                isSbpLogo
                                  ? styles.payNetworkImgSbp
                                  : styles.payNetworkImg
                              }
                            />
                          ) : (
                            <strong>{el.network?.name} : </strong>
                          )}
                          {el.content || ""}
                        </span>
                        <button
                          type="button"
                          className={styles.copyBtn}
                          aria-label={t("validate.copyPaymentAria")}
                          onClick={() => handleCopyPayment(el.content || "")}
                        >
                          <Copy size={16} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.payMethodsHint}>
                  {t("validate.noPaymentMethods")}
                </p>
              )}
            </div>

            <div className={styles.proofNotice} role="note">
              <div className={styles.proofNoticeIcon} aria-hidden>
                <Camera size={18} strokeWidth={1.75} />
              </div>
              <div>
                <p className={styles.proofNoticeTitle}>
                  {t("validate.proofRequiredTitle")}
                </p>
                <p className={styles.proofNoticeText}>
                  {t("validate.proofRequiredHint")}
                </p>
              </div>
            </div>

            <div className={styles.proofSection}>
              <p className={styles.proofLabel}>{t("validate.proofLabel")}</p>
              <p className={styles.proofHint}>{t("validate.proofHint")}</p>

              <input
                ref={fileInputRef}
                id="proofFile"
                type="file"
                accept={PROOF_FILE_ACCEPT}
                multiple
                className={styles.fileInput}
                onChange={handleFileChange}
              />

              {proofFiles.length > 0 && (
                <div className={styles.previewList}>
                  {proofFiles.map(({ file, previewUrl }, index) => (
                    <div key={previewUrl} className={styles.previewWrap}>
                      {isProofPdf(file.type) ? (
                        <div
                          className={styles.previewImage}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "rgba(0,0,0,0.06)",
                          }}
                          aria-label={t("validate.proofPreview", {
                            n: index + 1,
                          })}
                        >
                          <FileText size={28} aria-hidden="true" />
                        </div>
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={previewUrl}
                          alt={t("validate.proofPreview", { n: index + 1 })}
                          className={styles.previewImage}
                        />
                      )}
                      <button
                        type="button"
                        className={styles.removePreview}
                        onClick={() => removeProof(index)}
                        aria-label={t("validate.removeImage", { n: index + 1 })}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <label
                htmlFor="proofFile"
                className={styles.uploadZone}
                style={{
                  opacity: proofFiles.length >= MAX_PROOF_FILES ? 0.5 : 1,
                  pointerEvents:
                    proofFiles.length >= MAX_PROOF_FILES ? "none" : undefined,
                }}
              >
                <ImageIcon size={28} className={styles.uploadIcon} />
                <span>
                  {proofFiles.length > 0
                    ? t("validate.addMoreFiles")
                    : t("validate.chooseFiles")}
                </span>
                <span className={styles.uploadFormats}>
                  JPG, PNG, WEBP, PDF · max {MAX_PROOF_FILES} · 10 Mo
                </span>
              </label>
            </div>

            <button
              className={styles.confirmBtn}
              type="button"
              onClick={handleConfirm}
              disabled={
                isSubmitting ||
                isUpdatingTransaction ||
                !proofFiles.length ||
                (isPaymentCardOrigin && !linkedCard)
              }
            >
              {isSubmitting || isUpdatingTransaction ? (
                <>
                  <span className={styles.spinner} /> {t("validate.confirming")}
                </>
              ) : (
                <>
                  <Check size={18} /> {t("common.confirm")}
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

export default function ValidatePage() {
  return (
    <Suspense fallback={<Loading />}>
      <ValidateFlow />
    </Suspense>
  );
}

"use client";

import CampaignRoundedIcon from "@mui/icons-material/CampaignRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import { Box, Button, Chip, IconButton, Stack, Typography, alpha } from "@mui/material";
import { useTranslation } from "react-i18next";
import { LocalizedLink as Link } from "@/components/client/LocalizedLink";
import type { AnnouncementNotification } from "@/store/notifications";
import { useNotifications } from "./useNotifications";

export function ImportantAnnouncementBanner({
  notifications,
}: {
  readonly notifications: readonly AnnouncementNotification[];
}) {
  const { t } = useTranslation();
  const { isVisible, activeBanner, markAsRead, dismissBanner } = useNotifications(notifications);

  if (!isVisible || !activeBanner) return null;

  return (
    <Box
      role="region"
      aria-label={t("notifications.importantBannerLabel")}
      sx={{
        borderBottom: "1px solid",
        borderColor: (theme) => alpha(theme.palette.primary.main, 0.25),
        bgcolor: (theme) => alpha(theme.palette.primary.main, 0.08),
        '[data-mui-color-scheme="dark"] &': {
          bgcolor: (theme) => alpha(theme.palette.primary.main, 0.16),
        },
        px: { xs: 1.5, sm: 2, md: 3 },
        py: 1,
        flexShrink: 0,
      }}
    >
      <Stack
        direction="row"
        spacing={1.25}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          maxWidth: "100%",
        }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0, flexGrow: 1 }}>
          <CampaignRoundedIcon
            color="primary"
            fontSize="small"
            sx={{ flexShrink: 0, display: { xs: "none", sm: "inline-flex" } }}
          />
          <Chip
            label={t("notifications.importantBadge")}
            size="small"
            color="error"
            sx={{
              height: 20,
              fontSize: "0.68rem",
              fontWeight: 700,
              flexShrink: 0,
              "& .MuiChip-label": { px: 0.75 },
            }}
          />
          <Typography
            variant="body2"
            sx={{
              fontWeight: 600,
              color: "text.primary",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {activeBanner.title}
          </Typography>
        </Stack>

        <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", flexShrink: 0 }}>
          <Button
            component={Link}
            href={`/blog/${activeBanner.slug}`}
            size="small"
            variant="contained"
            endIcon={<ArrowForwardRoundedIcon sx={{ fontSize: 15 }} />}
            onClick={() => {
              markAsRead(activeBanner.id);
              dismissBanner(activeBanner.id);
            }}
            sx={{
              textTransform: "none",
              fontWeight: 600,
              fontSize: "0.75rem",
              py: 0.25,
              px: 1.25,
              minHeight: 28,
              borderRadius: 1.5,
              whiteSpace: "nowrap",
            }}
          >
            {t("notifications.readMore")}
          </Button>
          <IconButton
            size="small"
            aria-label={t("notifications.dismiss")}
            onClick={() => dismissBanner(activeBanner.id)}
            sx={{ color: "text.secondary" }}
          >
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Stack>
      </Stack>
    </Box>
  );
}

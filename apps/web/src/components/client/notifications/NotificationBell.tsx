"use client";

import DoneAllRoundedIcon from "@mui/icons-material/DoneAllRounded";
import NotificationsNoneRoundedIcon from "@mui/icons-material/NotificationsNoneRounded";
import NotificationsRoundedIcon from "@mui/icons-material/NotificationsRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import {
  Badge,
  Box,
  Button,
  Chip,
  Divider,
  IconButton,
  List,
  ListItemButton,
  Popover,
  Stack,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LocalizedLink as Link } from "@/components/client/LocalizedLink";
import type { AnnouncementNotification } from "@/store/notifications";
import { iconButtonBordered } from "@/theme/sx";
import { useNotifications } from "./useNotifications";

function formatNotificationDate(isoDate: string, lang: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(lang === "ja" ? "ja-JP" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function NotificationBell({
  notifications,
  language,
}: {
  readonly notifications: readonly AnnouncementNotification[];
  readonly language: string;
}) {
  const { t } = useTranslation();
  const { isVisible, readIdSet, unreadCount, markAsRead, markAllAsRead } =
    useNotifications(notifications);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);

  if (!isVisible) return null;

  const open = Boolean(anchorEl);

  return (
    <>
      <Tooltip title={t("notifications.title")}>
        <IconButton
          color="primary"
          size="small"
          aria-label={t("notifications.title")}
          aria-controls={open ? "notifications-popover" : undefined}
          aria-haspopup="true"
          aria-expanded={open}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          sx={iconButtonBordered()}
        >
          <Badge
            badgeContent={unreadCount}
            color="error"
            max={9}
            sx={{
              "& .MuiBadge-badge": {
                fontSize: "0.65rem",
                minWidth: 16,
                height: 16,
                padding: "0 4px",
              },
            }}
          >
            {unreadCount > 0 ? (
              <NotificationsRoundedIcon fontSize="small" />
            ) : (
              <NotificationsNoneRoundedIcon fontSize="small" />
            )}
          </Badge>
        </IconButton>
      </Tooltip>

      <Popover
        id="notifications-popover"
        open={open}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          paper: {
            sx: {
              mt: 1,
              width: { xs: "calc(100vw - 24px)", sm: 380 },
              maxWidth: 400,
              borderRadius: 2.5,
              border: "1px solid",
              borderColor: "divider",
              overflow: "hidden",
            },
          },
        }}
      >
        <Stack
          direction="row"
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            px: 2,
            py: 1.5,
            bgcolor: "background.paper",
          }}
        >
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              {t("notifications.title")}
            </Typography>
            {unreadCount > 0 ? (
              <Chip
                label={t("notifications.unreadCount", { count: unreadCount })}
                size="small"
                color="primary"
                sx={{ height: 20, fontSize: "0.7rem", fontWeight: 700 }}
              />
            ) : null}
          </Stack>
          {unreadCount > 0 ? (
            <Button
              size="small"
              startIcon={<DoneAllRoundedIcon fontSize="small" />}
              onClick={markAllAsRead}
              sx={{ fontSize: "0.75rem", textTransform: "none", py: 0.25 }}
            >
              {t("notifications.markAllRead")}
            </Button>
          ) : null}
        </Stack>

        <Divider />

        {notifications.length === 0 ? (
          <Box sx={{ px: 2.5, py: 4, textAlign: "center" }}>
            <Typography variant="body2" color="text.secondary">
              {t("notifications.empty")}
            </Typography>
          </Box>
        ) : (
          <List disablePadding sx={{ maxHeight: 360, overflowY: "auto" }}>
            {notifications.map((item, index) => {
              const isUnread = !readIdSet.has(item.id);
              const isImportant = item.priority === "important";
              return (
                <Box key={item.id}>
                  <ListItemButton
                    component={Link}
                    href={`/blog/${item.slug}`}
                    onClick={() => {
                      markAsRead(item.id);
                      setAnchorEl(null);
                    }}
                    sx={{
                      alignItems: "flex-start",
                      px: 2,
                      py: 1.5,
                      gap: 1.25,
                      bgcolor: isUnread
                        ? (theme) => alpha(theme.palette.primary.main, 0.06)
                        : "transparent",
                      "&:hover": {
                        bgcolor: (theme) => alpha(theme.palette.primary.main, 0.1),
                      },
                    }}
                  >
                    <Box
                      sx={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        mt: 0.9,
                        flexShrink: 0,
                        bgcolor: isUnread
                          ? isImportant
                            ? "error.main"
                            : "primary.main"
                          : "transparent",
                      }}
                    />
                    <Stack spacing={0.5} sx={{ minWidth: 0, flexGrow: 1 }}>
                      <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                        {isImportant ? (
                          <Chip
                            label={t("notifications.importantBadge")}
                            size="small"
                            color="error"
                            sx={{
                              height: 18,
                              fontSize: "0.65rem",
                              fontWeight: 700,
                              "& .MuiChip-label": { px: 0.75 },
                            }}
                          />
                        ) : null}
                        <Typography variant="caption" color="text.secondary">
                          {formatNotificationDate(item.date, language)}
                        </Typography>
                      </Stack>
                      <Typography
                        variant="body2"
                        sx={{
                          fontWeight: isUnread ? 700 : 500,
                          color: "text.primary",
                          lineHeight: 1.4,
                        }}
                      >
                        {item.title}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                          lineHeight: 1.4,
                        }}
                      >
                        {item.description}
                      </Typography>
                    </Stack>
                  </ListItemButton>
                  {index < notifications.length - 1 ? <Divider /> : null}
                </Box>
              );
            })}
          </List>
        )}

        <Divider />

        <Box sx={{ px: 1.5, py: 1, textAlign: "center", bgcolor: "background.paper" }}>
          <Button
            component={Link}
            href="/blog"
            size="small"
            fullWidth
            endIcon={<OpenInNewRoundedIcon sx={{ fontSize: 14 }} />}
            onClick={() => setAnchorEl(null)}
            sx={{ fontSize: "0.78rem", textTransform: "none" }}
          >
            {t("notifications.viewAllBlog")}
          </Button>
        </Box>
      </Popover>
    </>
  );
}

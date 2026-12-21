from fastapi import APIRouter, Depends, HTTPException, Request, Path, Body
from ..firestore_client import db
from ..auth import get_current_user, require_role
from ..middleware.rate_limiting import read_rate_limit, write_rate_limit
from datetime import datetime
import logging
from typing import Optional
from google.cloud.firestore import Query as FirestoreQuery
from ..utils.database import execute_with_timeout
from ..security.access_matrix import require_permission

# Fixed: Removed FieldPath import to resolve deployment issues

router = APIRouter(prefix="/leagues")


def _resolve_scoped_invited_event_id(
    *,
    role: str,
    code: str,
    req: dict | None,
    joined_via_event_code: bool,
) -> Optional[str]:
    if role not in {"viewer", "coach"}:
        return None

    if joined_via_event_code:
        return code

    if not isinstance(req, dict):
        return None

    invited_event_id = req.get("invited_event_id")
    if not invited_event_id:
        return None

    normalized = str(invited_event_id).strip()
    return normalized or None


def _validate_invited_event_scope(event_id: str, expected_league_id: str) -> None:
    event_ref = db.collection("events").document(event_id)
    event_doc = event_ref.get()
    if not event_doc.exists:
        raise HTTPException(status_code=400, detail="Invalid invited_event_id")

    event_data = event_doc.to_dict() or {}
    event_league_id = event_data.get("league_id")
    if event_league_id != expected_league_id:
        raise HTTPException(
            status_code=400, detail="Invited event does not belong to this league"
        )
    if event_data.get("deleted_at"):
        raise HTTPException(
            status_code=400, detail="Invited event is no longer available"
        )


def _merge_event_scope(existing_ids, invited_event_id: str):
    merged_ids = []
    seen = set()
    for value in list(existing_ids or []) + [invited_event_id]:
        normalized = str(value).strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        merged_ids.append(normalized)
    return merged_ids


@router.get("/me")
@read_rate_limit()
def get_my_leagues(request: Request, current_user=Depends(get_current_user)):
    """
    Get all leagues that the current user is a member of.

    Uses optimized fast-path lookup via user_memberships collection.
    Falls back to legacy subcollection scan if needed.
    """
    logging.info(f"[GET] /leagues/me called by user: {current_user}")
    user_id = current_user["uid"]

    try:
        # FAST PATH: Direct user membership lookup (O(1) operation)
        logging.info(f"🚀 Checking user_memberships for user {user_id}")

        user_memberships_ref = db.collection("user_memberships").document(user_id)
        user_doc = execute_with_timeout(
            user_memberships_ref.get,
            timeout=5,
            operation_name="user_memberships lookup",
        )

        if user_doc.exists and user_doc.to_dict().get("leagues"):
            # NEW SYSTEM: Fast lookup path
            membership_data = user_doc.to_dict()
            league_memberships = membership_data.get("leagues", {})

            if league_memberships:
                # Batch get all league details in parallel
                league_ids = list(league_memberships.keys())
                logging.info(
                    f"📊 Batch fetching {len(league_ids)} leagues for user {user_id}"
                )

                # Use batch get for maximum efficiency
                league_refs = [
                    db.collection("leagues").document(league_id)
                    for league_id in league_ids
                ]
                # PERFORMANCE: Direct batch get without timeout wrapper overhead
                league_docs = execute_with_timeout(
                    lambda: db.get_all(league_refs),
                    timeout=8,
                    operation_name="batch league get",
                )

                user_leagues = []
                for league_doc in league_docs:
                    if league_doc.exists:
                        league_data = league_doc.to_dict()
                        league_data["id"] = league_doc.id

                        # Get role from membership data
                        membership_info = league_memberships.get(league_doc.id, {})
                        role = membership_info.get("role", "unknown")
                        league_data["role"] = role

                        user_leagues.append(league_data)
                        logging.info(
                            f"  ✅ League {league_doc.id} ({league_data.get('name', 'Unknown')}) with role: {role}"
                        )

                # CRITICAL: Protect against None or empty
                # Ensure we always return a list, never None
                if user_leagues and len(user_leagues) > 0:
                    # Sort by creation date (newest first)
                    user_leagues.sort(
                        key=lambda x: x.get("created_at", ""), reverse=True
                    )
                    logging.info(
                        f"🚀 Fast path: returned {len(user_leagues)} leagues for user {user_id}"
                    )
                    return {"leagues": user_leagues}

        # LEGACY PATH: Only if new system has no data - OPTIMIZED for extreme cold starts
        logging.info(
            f"🔄 No user_memberships found, checking legacy system for user {user_id}"
        )

        # Reduced limit for faster cold start response
        leagues_query = (
            db.collection("leagues")
            .order_by("created_at", direction=FirestoreQuery.DESCENDING)
            .limit(5)
        )
        all_leagues = execute_with_timeout(
            lambda: list(leagues_query.stream()),
            timeout=8,
            operation_name="leagues stream",
        )

        # Check membership in each league (old way) with longer timeouts
        user_leagues = []
        migration_data = {}

        for league_doc in all_leagues:
            league_id = league_doc.id

            try:
                member_ref = (
                    db.collection("leagues")
                    .document(league_id)
                    .collection("members")
                    .document(user_id)
                )
                member_doc = execute_with_timeout(
                    member_ref.get, timeout=5, operation_name="member lookup"
                )

                if member_doc.exists:
                    # Found membership - prepare for migration
                    league_data = league_doc.to_dict()
                    league_data["id"] = league_id

                    member_data = member_doc.to_dict()
                    role = member_data.get("role", "unknown")
                    league_data["role"] = role

                    user_leagues.append(league_data)

                    # Prepare migration data
                    migration_data[league_id] = {
                        "role": role,
                        "joined_at": member_data.get(
                            "joined_at", datetime.utcnow().isoformat()
                        ),
                        "league_name": league_data.get("name", "Unknown League"),
                    }

                    logging.info(
                        f"  🔄 Found legacy membership: {league_id} ({league_data.get('name', 'Unknown')}) with role: {role}"
                    )

            except Exception as e:
                logging.warning(
                    f"Error checking legacy membership in league {league_id}: {str(e)}"
                )
                continue

        # CRITICAL: Protect against None or non-list types
        # Ensure we always work with a valid list
        if not isinstance(user_leagues, list):
            user_leagues = []

        if not user_leagues or len(user_leagues) == 0:
            # INFO level (not WARN/ERROR) - empty state is valid for new users
            logging.info(
                f"No leagues found for user {user_id} - returning empty array (new user)"
            )
            return {"leagues": []}

        # MIGRATE: Create user_memberships document for future speed (async to not block response)
        if migration_data:
            try:
                migration_doc = {"leagues": migration_data}
                execute_with_timeout(
                    lambda: user_memberships_ref.set(migration_doc),
                    timeout=6,
                    operation_name="user_memberships migrate",
                )
                logging.info(
                    f"✅ Migrated {len(migration_data)} leagues to new system for user {user_id}"
                )
            except Exception as e:
                logging.error(f"⚠️ Migration failed (non-critical): {str(e)}")

        # Sort and return legacy data
        user_leagues.sort(key=lambda x: x.get("created_at", ""), reverse=True)
        logging.info(
            f"🎉 Legacy path: returned {len(user_leagues)} leagues for user {user_id}"
        )
        return {"leagues": user_leagues}

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"Error in get_my_leagues: {str(e)}")
        # More specific error messages for debugging
        if "timeout" in str(e).lower():
            raise HTTPException(
                status_code=504,
                detail="Database operation timed out during server startup. Please try again.",
            )
        else:
            raise HTTPException(
                status_code=500,
                detail="Failed to retrieve leagues due to server initialization",
            )


@router.post("/")
@write_rate_limit()
def create_league(
    request: Request, req: dict, current_user=Depends(require_role("organizer"))
):
    """
    Create a new league.

    The creating user is automatically added as an organizer member.
    Uses atomic batch operation to create league, membership, and user_memberships entry.
    """
    logging.info(f"[POST] /leagues called by user: {current_user} with req: {req}")
    user_id = current_user["uid"]
    name = req.get("name")

    if not name:
        raise HTTPException(status_code=400, detail="League name is required")

    try:
        # PERFORMANCE OPTIMIZATION: Use Firestore batch for atomic writes
        # This reduces 3-4 sequential calls to 1 batch operation (75% improvement)
        batch = db.batch()
        league_ref = db.collection("leagues").document()

        # Prepare timestamps once for consistency
        created_at = datetime.utcnow().isoformat()

        # 1. League document
        league_data = {
            "name": name,
            "created_by_user_id": user_id,
            "created_at": created_at,
        }
        batch.set(league_ref, league_data)

        # 2. Member document
        member_ref = league_ref.collection("members").document(user_id)
        member_data = {
            "role": "organizer",
            "joined_at": created_at,
            "email": current_user.get("email"),
            "name": current_user.get("name", "Unknown"),
        }
        batch.set(member_ref, member_data)

        # 3. User memberships for fast lookup
        user_memberships_ref = db.collection("user_memberships").document(user_id)
        membership_update = {
            "leagues": {
                league_ref.id: {
                    "role": "organizer",
                    "joined_at": created_at,
                    "league_name": name,
                }
            }
        }
        batch.set(user_memberships_ref, membership_update, merge=True)

        # Execute all operations atomically
        logging.info(f"[BATCH] Executing atomic league creation for user {user_id}")
        batch.commit()

        logging.info(
            f"🎉 League created with id {league_ref.id} by user {user_id} using batch operation"
        )
        return {"league_id": league_ref.id}

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"Error creating league: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to create league")


@router.post("/join/{code}")
@write_rate_limit()
def join_league(
    request: Request,
    code: str = Path(..., regex=r"^.{1,50}$"),
    req: dict | None = None,
    current_user=Depends(get_current_user),
):
    """
    Join a league using a league code or event code.

    Requires verified email. Users cannot join as organizer via public code.
    Supports event codes - resolves to parent league automatically.
    """
    logging.info(
        f"[POST] /leagues/join/{code} called by user: {current_user} with req: {req}"
    )

    # Security Check 1: Email Verification
    if not current_user.get("email_verified", False):
        raise HTTPException(status_code=403, detail="Email verification required")

    user_id = current_user["uid"]

    # Security Check 2: Role Validation
    # Default to viewer to avoid implicit coach joins without event scoping.
    requested_role = req.get("role", "viewer") if req else "viewer"

    # Strictly forbid joining as organizer via public code
    if requested_role == "organizer":
        logging.warning(
            f"Security Alert: User {user_id} attempted to join as organizer via code. Blocked."
        )
        raise HTTPException(
            status_code=403,
            detail="Cannot join as organizer via public code. Please contact a league admin.",
        )

    # Whitelist allowed roles
    if requested_role not in ["coach", "viewer", "player"]:
        raise HTTPException(
            status_code=400,
            detail="Invalid role. Allowed roles are: coach, viewer, player",
        )

    role = requested_role

    try:
        resolved_league_id = code
        joined_via_event_code = False
        invited_event_id = None

        # PERFORMANCE: Attempt direct league lookup first
        league_ref = db.collection("leagues").document(resolved_league_id)
        league_doc = league_ref.get()

        if not league_doc.exists:
            logging.warning(
                f"League document does not exist for ID: {code}. Attempting event fallback."
            )
            event_ref = db.collection("events").document(code)
            event_doc = event_ref.get()

            if not event_doc.exists:
                logging.warning(f"No league or event found for code: {code}")
                raise HTTPException(status_code=404, detail="League not found")

            event_data = event_doc.to_dict() or {}
            fallback_league_id = event_data.get("league_id")
            if not fallback_league_id:
                logging.error(f"Event {code} is missing league_id reference")
                raise HTTPException(
                    status_code=404, detail="League not found for this event code"
                )

            logging.info(
                f"Treated join code {code} as event ID. Resolved league {fallback_league_id}"
            )
            resolved_league_id = fallback_league_id
            joined_via_event_code = True

            league_ref = db.collection("leagues").document(resolved_league_id)
            league_doc = league_ref.get()

            if not league_doc.exists:
                logging.error(
                    f"Event {code} referenced missing league {resolved_league_id}"
                )
                raise HTTPException(
                    status_code=404, detail="League not found for this event code"
                )

        invited_event_id = _resolve_scoped_invited_event_id(
            role=role,
            code=code,
            req=req,
            joined_via_event_code=joined_via_event_code,
        )
        if role == "coach" and not invited_event_id:
            # Deny-by-default for coaches: they must join via event invite so
            # membership is never created without scoped event access.
            raise HTTPException(
                status_code=400,
                detail="Coach must join via event invite",
            )
        if invited_event_id:
            _validate_invited_event_scope(
                event_id=invited_event_id,
                expected_league_id=resolved_league_id,
            )

        member_ref = league_ref.collection("members").document(user_id)
        existing_member = member_ref.get()
        existing_member_data = (
            existing_member.to_dict() if existing_member.exists else {}
        )

        league_data = league_doc.to_dict()
        league_name = league_data.get("name", "Unknown League")

        if existing_member.exists:
            existing_role = (existing_member_data.get("role") or "").lower()
            user_memberships_ref = db.collection("user_memberships").document(user_id)
            user_memberships_doc = user_memberships_ref.get()
            memberships_data = (
                (user_memberships_doc.to_dict() or {})
                if user_memberships_doc.exists
                else {}
            )
            leagues_map = memberships_data.get("leagues", {})
            league_membership = leagues_map.get(resolved_league_id, {})
            fast_path_role = (league_membership.get("role") or "").lower()
            scoped_role = (
                existing_role
                if existing_role in {"viewer", "coach"}
                else (
                    fast_path_role
                    if fast_path_role in {"viewer", "coach"}
                    else (role if role in {"viewer", "coach"} else "")
                )
            )
            if scoped_role in {"viewer", "coach"} and invited_event_id:
                # Existing scoped roles can accumulate event-scoped invite access.
                scope_field = (
                    "viewer_event_ids" if scoped_role == "viewer" else "coach_event_ids"
                )
                merged_event_ids = _merge_event_scope(
                    existing_member_data.get(scope_field), invited_event_id
                )
                batch = db.batch()
                member_patch = {scope_field: merged_event_ids}
                if existing_role not in {"viewer", "coach"}:
                    member_patch["role"] = scoped_role
                batch.set(member_ref, member_patch, merge=True)

                existing_scoped_ids = league_membership.get(scope_field)
                if not existing_scoped_ids:
                    existing_scoped_ids = existing_member_data.get(scope_field, [])
                merged_user_membership_ids = _merge_event_scope(
                    existing_scoped_ids, invited_event_id
                )
                membership_patch = {
                    "role": scoped_role,
                    "league_name": league_name,
                    scope_field: merged_user_membership_ids,
                }
                joined_at = league_membership.get(
                    "joined_at"
                ) or existing_member_data.get("joined_at")
                if joined_at:
                    membership_patch["joined_at"] = joined_at
                batch.set(
                    user_memberships_ref,
                    {"leagues": {resolved_league_id: membership_patch}},
                    merge=True,
                )
                batch.commit()

            logging.warning(f"User {user_id} already in league {resolved_league_id}")
            # Return success with league name even if already a member
            response_payload = {
                "joined": True,
                "league_id": resolved_league_id,
                "league_name": league_name,
                "joined_via_event_code": joined_via_event_code,
            }
            if scoped_role in {"viewer", "coach"} and invited_event_id:
                response_payload["invited_event_id"] = invited_event_id
            return response_payload

        # PERFORMANCE OPTIMIZATION: Use batch write for atomic join operation
        join_time = datetime.utcnow().isoformat()
        batch = db.batch()

        # 1. Add user as member
        member_data = {
            "role": role,
            "joined_at": join_time,
            "email": current_user.get("email"),
            "name": current_user.get("name", "Unknown"),
        }
        if role in {"viewer", "coach"} and invited_event_id:
            scope_field = "viewer_event_ids" if role == "viewer" else "coach_event_ids"
            member_data[scope_field] = [invited_event_id]
        batch.set(member_ref, member_data)

        # 2. Update user_memberships for fast lookup
        user_memberships_ref = db.collection("user_memberships").document(user_id)
        membership_update = {
            "leagues": {
                resolved_league_id: {
                    "role": role,
                    "joined_at": join_time,
                    "league_name": league_name,
                    **(
                        {
                            (
                                "viewer_event_ids"
                                if role == "viewer"
                                else "coach_event_ids"
                            ): [invited_event_id]
                        }
                        if role in {"viewer", "coach"} and invited_event_id
                        else {}
                    ),
                }
            }
        }
        batch.set(user_memberships_ref, membership_update, merge=True)

        # Execute both operations atomically
        logging.info("[BATCH] Preparing to write membership to paths:")
        logging.info(
            f"  1. {getattr(member_ref, 'path', f'leagues/{resolved_league_id}/members/{user_id}')}"
        )
        logging.info(
            f"  2. {getattr(user_memberships_ref, 'path', f'user_memberships/{user_id}')} (update)"
        )

        logging.info(
            f"[BATCH] Executing atomic join operation for user {user_id} in league {resolved_league_id}"
        )
        batch.commit()
        logging.info(
            f"[BATCH] Successfully committed membership writes for user {user_id}"
        )

        logging.info(
            f"User {user_id} joined league {resolved_league_id} as {role} using batch operation"
        )
        response_payload = {
            "joined": True,
            "league_id": resolved_league_id,
            "league_name": league_name,
        }
        if joined_via_event_code:
            response_payload["joined_via_event_code"] = True
        if invited_event_id:
            response_payload["invited_event_id"] = invited_event_id
        return response_payload

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"Error joining league: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to join league")


@router.get("/{league_id}/teams")
@read_rate_limit()
@require_permission("teams", "list", target="league", target_param="league_id")
def list_teams(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    page: int = 0,
    limit: int = 0,
    current_user=Depends(get_current_user),
):
    """
    List all teams in a league.

    Supports optional pagination with page and limit parameters.
    """
    try:
        teams_ref = db.collection("leagues").document(league_id).collection("teams")
        # Bound list stream to avoid long-hanging requests
        teams_stream = execute_with_timeout(
            lambda: list(teams_ref.stream()), timeout=8, operation_name="teams stream"
        )
        items = [dict(t.to_dict(), id=t.id) for t in teams_stream]
        if page and limit:
            start = (max(page, 1) - 1) * max(limit, 1)
            end = start + limit
            teams = items[start:end]
        else:
            teams = items
        return {"teams": teams}
    except Exception as e:
        logging.error(f"Error retrieving teams: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to retrieve teams")


@router.get("/{league_id}/invitations")
@read_rate_limit()
@require_permission("invitations", "list", target="league", target_param="league_id")
def list_invitations(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    page: int = 0,
    limit: int = 0,
    current_user=Depends(get_current_user),
):
    """
    List all pending invitations for a league.

    Supports optional pagination with page and limit parameters.
    """
    try:
        invitations_ref = (
            db.collection("leagues").document(league_id).collection("invitations")
        )
        invitations_stream = execute_with_timeout(
            lambda: list(invitations_ref.stream()),
            timeout=8,
            operation_name="invitations stream",
        )
        items = [dict(i.to_dict(), id=i.id) for i in invitations_stream]
        if page and limit:
            start = (max(page, 1) - 1) * max(limit, 1)
            end = start + limit
            invitations = items[start:end]
        else:
            invitations = items
        return {"invitations": invitations}
    except Exception as e:
        logging.error(f"Error retrieving invitations: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to retrieve invitations")


@router.get("/{league_id}/members")
@read_rate_limit()
@require_permission("league_members", "list", target="league", target_param="league_id")
def list_league_members(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    current_user=Depends(get_current_user),
):
    """
    List all members of a league with their roles and permissions.

    Returns member details including role, email, name, and disabled status.
    """
    try:
        members_ref = db.collection("leagues").document(league_id).collection("members")
        # Use stream for efficient listing
        members_stream = execute_with_timeout(
            lambda: list(members_ref.stream()),
            timeout=8,
            operation_name="league members stream",
        )

        members = []
        for doc in members_stream:
            data = doc.to_dict()
            data["id"] = doc.id
            members.append(data)

        return {"members": members}
    except Exception as e:
        logging.error(f"Error listing league members: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to list league members")


@router.get("/{league_id}/members/{member_id}")
@read_rate_limit()
@require_permission("league_members", "read", target="league", target_param="league_id")
def get_league_member(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    member_id: str = Path(..., regex=r"^.{1,50}$"),
    current_user=Depends(get_current_user),
):
    """
    Get a specific member's details including role and write permissions.

    Used by frontend to check coach write permissions for UI state (e.g., showing
    edit buttons vs read-only banner). Reads from the same dual-storage system as
    ensure_league_access() for consistency with backend authorization.

    Returns membership record with: role, canWrite, name, email, disabled status.

    SECURITY: Non-organizers can only read their own membership details.
    """
    try:
        # SECURITY CHECK: Verify organizer status or self-read
        # Note: current_user["role"] is GLOBAL role from users collection,
        # but we need LEAGUE-SPECIFIC role since a user can be organizer in one league
        # and coach in another. Must check league membership to get league role.

        current_user_league_role = None
        current_user_uid = current_user["uid"]

        # Get current user's role in THIS specific league
        try:
            # Fast path
            current_memberships_ref = db.collection("user_memberships").document(
                current_user_uid
            )
            current_memberships_doc = execute_with_timeout(
                lambda: current_memberships_ref.get(),
                timeout=5,
                operation_name="check current user league role",
            )

            if current_memberships_doc.exists:
                leagues_data = current_memberships_doc.to_dict().get("leagues", {})
                current_membership = leagues_data.get(league_id)
                if current_membership:
                    current_user_league_role = current_membership.get("role")

            if not current_user_league_role:
                # Fallback to legacy
                current_member_ref = (
                    db.collection("leagues")
                    .document(league_id)
                    .collection("members")
                    .document(current_user_uid)
                )
                current_member_doc = execute_with_timeout(
                    lambda: current_member_ref.get(),
                    timeout=5,
                    operation_name="check current user legacy role",
                )
                if current_member_doc.exists:
                    current_user_league_role = current_member_doc.to_dict().get("role")

        except Exception as role_check_err:
            logging.error(
                f"[SECURITY] Failed to determine current user's league role: {role_check_err}"
            )
            # Continue without role - will fail authorization below if not self-read

        # AUTHORIZATION: Only organizers can read other members' details
        if current_user_league_role != "organizer":
            if current_user_uid != member_id:
                logging.warning(
                    f"[SECURITY] User {current_user_uid} (league role: {current_user_league_role}) "
                    f"attempted to read member {member_id}'s permissions without authorization"
                )
                raise HTTPException(
                    status_code=403,
                    detail="You can only view your own permission details. Contact an organizer if you need information about other members.",
                )

        logging.info(
            f"[SECURITY] Authorization passed: User {current_user_uid} "
            f"(league role: {current_user_league_role}) reading member {member_id}"
        )

        # FETCH MEMBER DATA
        membership = None

        # Fast path: user_memberships document (matches ensure_league_access logic)
        memberships_ref = db.collection("user_memberships").document(member_id)
        memberships_doc = execute_with_timeout(
            lambda: memberships_ref.get(),
            timeout=5,
            operation_name="get member fast path",
        )

        if memberships_doc.exists:
            leagues_data = memberships_doc.to_dict().get("leagues", {})
            membership = leagues_data.get(league_id)

            if membership:
                logging.info(
                    f"[GET] Found member {member_id} in league {league_id} via fast path (user_memberships)"
                )

        if not membership:
            # Fallback: legacy members subcollection
            member_ref = (
                db.collection("leagues")
                .document(league_id)
                .collection("members")
                .document(member_id)
            )
            member_doc = execute_with_timeout(
                lambda: member_ref.get(),
                timeout=5,
                operation_name="get member legacy path",
            )
            if member_doc.exists:
                membership = member_doc.to_dict() or {}
                logging.info(
                    f"[GET] Found member {member_id} in league {league_id} via legacy path (members subcollection)"
                )

        if not membership:
            logging.warning(
                f"[GET] Member {member_id} not found in league {league_id} (neither fast nor legacy path)"
            )
            raise HTTPException(
                status_code=404, detail="Member not found in this league"
            )

        # Add member_id to response for frontend convenience
        membership["id"] = member_id

        # Log the permission state for debugging
        logging.info(
            f"[GET] Retrieved member {member_id} from league {league_id}: "
            f"role={membership.get('role', 'unknown')}, "
            f"canWrite={membership.get('canWrite', True)}, "
            f"disabled={membership.get('disabled', False)}"
        )

        return membership

    except HTTPException:
        raise
    except Exception as e:
        logging.error(
            f"Error retrieving league member {member_id} in league {league_id}: {str(e)}"
        )
        raise HTTPException(status_code=500, detail="Failed to retrieve member details")


@router.patch("/{league_id}/members/{member_id}/status")
@write_rate_limit()
@require_permission(
    "league_members", "update", target="league", target_param="league_id"
)
def update_member_status(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    member_id: str = Path(..., regex=r"^.{1,50}$"),
    status_data: dict = Body(...),
    current_user=Depends(get_current_user),
):
    try:
        disabled = status_data.get("disabled")
        if disabled is None:
            raise HTTPException(
                status_code=400, detail="Missing 'disabled' field in body"
            )

        logging.info(
            f"[PATCH] Updating member {member_id} status in league {league_id} to disabled={disabled}"
        )

        # ORPHAN PROTECTION: If disabling, check if this is the last active organizer
        if disabled:
            member_ref = (
                db.collection("leagues")
                .document(league_id)
                .collection("members")
                .document(member_id)
            )
            member_doc = execute_with_timeout(lambda: member_ref.get(), timeout=5)

            if member_doc.exists and member_doc.to_dict().get("role") == "organizer":
                # Check for other active organizers
                orgs_ref = (
                    db.collection("leagues").document(league_id).collection("members")
                )
                # Get all organizers and check disabled status in memory
                organizers = list(orgs_ref.where("role", "==", "organizer").stream())
                active_count = 0
                is_target_active = False

                for org in organizers:
                    org_data = org.to_dict()
                    if not org_data.get("disabled", False):
                        active_count += 1
                        if org.id == member_id:
                            is_target_active = True

                # If the target user is currently active and there are no other active organizers
                if is_target_active and active_count <= 1:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot disable the last active organizer. Promote another member first.",
                    )

        batch = db.batch()

        # 1. Update legacy member document
        member_ref = (
            db.collection("leagues")
            .document(league_id)
            .collection("members")
            .document(member_id)
        )
        batch.update(member_ref, {"disabled": disabled})

        # 2. Update user_memberships (FAST PATH)
        # We must update the nested field leagues.{league_id}.disabled
        user_membership_ref = db.collection("user_memberships").document(member_id)
        # Check if document exists first to avoid error on update
        user_doc = user_membership_ref.get()
        if user_doc.exists:
            batch.update(
                user_membership_ref, {f"leagues.{league_id}.disabled": disabled}
            )
        else:
            logging.warning(
                f"User membership doc not found for {member_id}, skipping fast path update"
            )

        batch.commit()

        return {"success": True, "disabled": disabled}

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"Error updating member status: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to update member status")


@router.patch("/{league_id}/members/{member_id}/write-permission")
@write_rate_limit()
@require_permission(
    "league_members", "update", target="league", target_param="league_id"
)
def update_member_write_permission(
    request: Request,
    league_id: str = Path(..., regex=r"^.{1,50}$"),
    member_id: str = Path(..., regex=r"^.{1,50}$"),
    permission_data: dict = Body(...),
    current_user=Depends(get_current_user),
):
    """
    Update per-coach write permission (canWrite field).

    This allows organizers to set individual coaches to read-only without
    disabling their access entirely. Only applies when event is unlocked.

    If event.isLocked = true, all non-organizers are read-only regardless
    of this setting.
    """
    try:
        can_write = permission_data.get("canWrite")
        if can_write is None:
            raise HTTPException(
                status_code=400, detail="Missing 'canWrite' field in body"
            )

        if not isinstance(can_write, bool):
            raise HTTPException(status_code=400, detail="'canWrite' must be a boolean")

        logging.info(
            f"[PATCH] Updating member {member_id} write permission in league {league_id} to canWrite={can_write}"
        )

        # Verify member exists and get current role
        member_ref = (
            db.collection("leagues")
            .document(league_id)
            .collection("members")
            .document(member_id)
        )
        member_doc = execute_with_timeout(lambda: member_ref.get(), timeout=5)

        if not member_doc.exists:
            raise HTTPException(status_code=404, detail="Member not found")

        member_data = member_doc.to_dict()
        member_role = member_data.get("role", "viewer")

        # Prevent changing organizer write permissions (they always have full access)
        if member_role == "organizer":
            raise HTTPException(
                status_code=400,
                detail="Cannot modify write permissions for organizers. Organizers always have full access.",
            )

        # Prevent user from revoking their own write access (would be confusing)
        if member_id == current_user["uid"]:
            raise HTTPException(
                status_code=400,
                detail="You cannot revoke your own write access. Ask another organizer to change your permissions.",
            )

        # Update both storage locations atomically
        batch = db.batch()

        # 1. Update legacy member document
        batch.update(member_ref, {"canWrite": can_write})

        # 2. Update user_memberships (FAST PATH)
        user_memberships_ref = db.collection("user_memberships").document(member_id)
        membership_update = {f"leagues.{league_id}.canWrite": can_write}
        batch.update(user_memberships_ref, membership_update)

        # Execute atomically
        batch.commit()

        logging.info(
            f"Updated member {member_id} ({member_role}) write permission to canWrite={can_write}"
        )

        return {
            "message": f"Write permission {'granted' if can_write else 'revoked'}",
            "canWrite": can_write,
            "member_id": member_id,
            "role": member_role,
        }

    except HTTPException:
        raise
    except Exception as e:
        logging.error(f"Error updating member write permission: {str(e)}")
        raise HTTPException(status_code=500, detail="Failed to update write permission")

/** Mirrors `Backend/app/api/schemas/admin.py`. */

export interface GroupRequest {
	id: string;
	group_name: string;
	requester_name: string;
	email: string;
	note: string | null;
	created_at: string;
}

export interface GroupAdmin {
	user_id: string;
	name: string;
	email: string;
	/** Never set a password or signed in with Google: can get a new link. */
	unclaimed: boolean;
}

export interface AdminGroup {
	id: string;
	name: string;
	nickname: string | null;
	member_count: number;
	admins: GroupAdmin[];
	created_at: string;
}

export interface SetPasswordLink {
	url: string;
	expires_at: string;
}

export interface AdminAssignment {
	user_id: string;
	name: string;
	email: string;
	outcome: 'created' | 'added' | 'promoted' | 'unchanged';
	link: SetPasswordLink | null;
}

/** What naming an admin produced, for the card at the top of the page.
 * `url` is set only for a link, which exists nowhere else. */
export interface Handover {
	name: string;
	email: string;
	groupName: string;
	url: string | null;
}
